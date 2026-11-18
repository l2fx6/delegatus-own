import { taskCompletionGeneration, taskCompletionPorts } from "@/lib/forge/taskCompletionPorts";
import type { Database, SQLQueryBindings } from "bun:sqlite";
import { observeSqlite, parseSqliteJson } from "@/lib/sqliteReadAttribution";
import { projectTaskPipelineIds, type TaskPipelineReadModel } from "@/lib/pipelines/taskBinding";
import type { Pipeline } from "@/lib/pipelines/types";
import type { BoardTask } from "@/lib/tasks/types";
import type { Source } from "./boardSelection";
/** Completion facts travel without prompts, summaries, media or role scaffolds.
 * Bootstrap is one validated metadata pass. Subsequent reads replay changes. */
const fields = ["id", "project", "createdAt", "workLinks", "taskIds", "state", "closedAt", "repoDir", "branch", "baseBranch", "baseRef", "lastPassedCommit", "taskLanding", "merge", "taskFinishes", "finishesTaskIds", "refreshOf", "cursor", "dismissedAt"];
const factsSql = `SELECT row_key, json_object(${fields.map(key => `'${key}',json_extract(value_json,'$.${key}')`).join(",")},
  'delivery',json_object('target',json_extract(value_json,'$.delivery.target'),'disposition',json_extract(value_json,'$.delivery.disposition')),
  'stages',json(COALESCE((SELECT json_group_array(json_object('id',json_extract(s.value,'$.id'),'kind',json_extract(s.value,'$.kind'),'next',json_extract(s.value,'$.next'),'role',json_extract(s.value,'$.role'))) FROM json_each(state_rows.value_json,'$.stages') s),'[]')),
  'runs',json(COALESCE((SELECT json_group_array(json_object('stageId',json_extract(r.value,'$.stageId'),'attempts',json(COALESCE((
    SELECT json_group_array(json_object('n',json_extract(a.value,'$.n'),'conversationId',json_extract(a.value,'$.conversationId'),'agentPath',json_extract(a.value,'$.agentPath'),'providerWait',json_extract(a.value,'$.providerWait'),'state',json_extract(a.value,'$.state'),'error',json_extract(a.value,'$.error'),'historical',json_extract(a.value,'$.historical'),'completedAt',json_extract(a.value,'$.completedAt'),'outputBaseHead',json_extract(a.value,'$.outputBaseHead'),
    'effectiveRole',json_object('roleId',json_extract(a.value,'$.effectiveRole.roleId'),'access',json_extract(a.value,'$.effectiveRole.access')),
    'report',json_object('provenance',json_object('pullRequest',json_extract(a.value,'$.report.provenance.pullRequest'),'head',json_extract(a.value,'$.report.provenance.head')))))
    FROM json_each(r.value,'$.attempts') a),'[]')))) FROM json_each(state_rows.value_json,'$.runs') r),'[]'))) AS facts
  FROM state_rows WHERE collection=?`;
export class TaskCompletionSelection {
  private versions = new Map<string, number>();
  private lanes = new Map<string, Pipeline>();
  private links = new Map<string, Set<string>>();
  private affected = new Set<string>();
  private statuses = new Map<string, string>();
  private taskVersion = -1;
  private completionGeneration: object | undefined;
  private completionRevision = 0;
  private dependents = new Map<string, Set<string>>();
  private branches = new Map<string, Set<string>>();
  generation = "";
  readonly work = { laneRows: 0, taskReads: 0 };
  constructor(readonly filename: string, readonly pipelineFilename: string) { }
  private affectDependents(branchKey: string, seen = new Set<string>()) {
    if(seen.has(branchKey))
      return;
    seen.add(branchKey);
    for(const key of this.dependents.get(branchKey) ?? []) {
      const lane = this.lanes.get(key);
      if(!lane)
        continue;
      for(const id of lane.taskIds ?? [])
        this.affected.add(id);
      this.affectDependents(`${lane.repoDir}:${lane.branch}`, seen);
    }
  }
  private put(key: string, lane: Pipeline | null) {
    const old = this.lanes.get(key);
    if(old) {
      this.affectDependents(`${old.repoDir}:${old.branch}`);
      const keyOfBase = `${old.repoDir}:${old.baseBranch}`;
      const children = this.dependents.get(keyOfBase);
      children?.delete(key);
      if(!children?.size)
        this.dependents.delete(keyOfBase);
    }
    if(old) {
      const branchKey = `${old.repoDir}:${old.branch}`;
      const owners = this.branches.get(branchKey);
      owners?.delete(key);
      if(!owners?.size)
        this.branches.delete(branchKey);
    }
    for(const id of old?.taskIds ?? []) {
      const links = this.links.get(id);
      links?.delete(key);
      if(!links?.size)
        this.links.delete(id);
      this.affected.add(id);
    }
    if(!lane) {
      this.lanes.delete(key);
      return;
    }
    this.lanes.set(key, lane);
    const keyOfBase = `${lane.repoDir}:${lane.baseBranch}`;
    const children = this.dependents.get(keyOfBase) ?? new Set();
    children.add(key);
    this.dependents.set(keyOfBase, children);
    this.affectDependents(`${lane.repoDir}:${lane.branch}`);
    const branchKey = `${lane.repoDir}:${lane.branch}`;
    const owners = this.branches.get(branchKey) ?? new Set();
    owners.add(key);
    this.branches.set(branchKey, owners);
    for(const id of lane.taskIds ?? []) {
      const links = this.links.get(id) ?? new Set();
      links.add(key);
      this.links.set(id, links);
      this.affected.add(id);
    }
  }
  private sync(db: Database, tasksDb: Database) {
    for(const collection of ["pipelines", "pipelines_archive"]) {
      const meta = db.query<{
        revision: number;
        change_floor: number;
      }, [
          string
        ]>("SELECT revision,change_floor FROM state_collections WHERE collection=?").get(collection);
      if(!meta)
        continue;
      const previous = this.versions.get(collection) ?? -1;
      if(meta.revision === previous)
        continue;
      const reset = previous < 0 || previous > meta.revision || previous < meta.change_floor;
      if(reset) {
        for(const key of this.lanes.keys())
          if(key.startsWith(`${collection}:`))
            this.put(key, null);
        for(const row of db.query<{
          row_key: string;
          facts: string;
        }, [
            string
          ]>(factsSql).all(collection)) {
          this.work.laneRows++;
          this.put(`${collection}:${row.row_key}`, parseSqliteJson(row.facts, db) as Pipeline);
        }
      }
      else {
        const changes = db.query<{
          row_key: string;
        }, [
            string,
            number,
            number
          ]>("SELECT DISTINCT row_key FROM state_changes WHERE collection=? AND revision>? AND revision<=?").all(collection, previous, meta.revision);
        for(const change of changes) {
          const row = db.query<{
            facts: string;
          }, [
              string,
              string
            ]>(`${factsSql} AND row_key=?`).get(collection, change.row_key);
          this.work.laneRows++;
          this.put(`${collection}:${change.row_key}`, row ? parseSqliteJson(row.facts, db) as Pipeline : null);
        }
      }
      this.versions.set(collection, meta.revision);
    }
    const meta = tasksDb.query<{
      revision: number;
      change_floor: number;
    }, [
      ]>("SELECT revision,change_floor FROM state_collections WHERE collection='tasks'").get();
    if(meta && meta.revision !== this.taskVersion) {
      const reset = this.taskVersion < 0 || this.taskVersion > meta.revision || this.taskVersion < meta.change_floor;
      const bindings: SQLQueryBindings[] = reset ? [] : [this.taskVersion, meta.revision];
      const sql = reset ? "SELECT row_key,json_extract(value_json,'$.status') AS status FROM state_rows WHERE collection='tasks' AND row_key GLOB 't:*'"
        : "SELECT c.row_key,json_extract(s.value_json,'$.status') AS status FROM (SELECT DISTINCT row_key FROM state_changes WHERE collection='tasks' AND revision>? AND revision<=?) c LEFT JOIN state_rows s ON s.collection='tasks' AND s.row_key=c.row_key WHERE c.row_key GLOB 't:*'";
      for(const row of tasksDb.query<{
        row_key: string;
        status: string;
      }, SQLQueryBindings[]>(sql).all(...bindings)) {
        const id = row.row_key.slice(2);
        this.affected.add(id);
      }
      this.taskVersion = meta.revision;
    }
    const completionGeneration = taskCompletionGeneration();
    if(completionGeneration !== this.completionGeneration) {
      this.completionGeneration = completionGeneration;
      this.completionRevision++;
      for(const id of this.links.keys())
        this.affected.add(id);
    }
    this.generation = JSON.stringify([this.taskVersion, [...this.versions], this.completionRevision]);
  }
  facts(taskId: string): Pipeline[] {
    const lanes = [...(this.links.get(taskId) ?? [])].flatMap(key => this.lanes.get(key) ?? []);
    const found = new Map(lanes.map(l => [l.id, l]));
    // The recorded base may name a linked parent outside this task's membership.
    for(const lane of found.values())
      for(const key of this.branches.get(`${lane.repoDir}:${lane.baseBranch}`) ?? []) {
        const parent = this.lanes.get(key)!;
        if(!found.has(parent.id))
          found.set(parent.id, parent);
      }
    return [...found.values()];
  }
  project(task: BoardTask): TaskPipelineReadModel { return projectTaskPipelineIds([task], this.facts(task.id), taskCompletionPorts())[0]!; }
  withSnapshot<T>(source: Source<BoardTask>, run: (index: TaskCompletionSelection, statuses: ReadonlyMap<string, string>) => T): T {
    const Database = (process.getBuiltinModule("bun:sqlite") as typeof import("bun:sqlite")).Database;
    const db = source.database ?? observeSqlite(new Database(this.filename, { readonly: true }), "board-selection");
    try {
      if(!source.database)
        db.exec("BEGIN");
      const pipelineDb = this.pipelineFilename === this.filename ? db : observeSqlite(new Database(this.pipelineFilename, { readonly: true }), "board-selection");
      try {
        if(pipelineDb !== db)
          pipelineDb.exec("BEGIN");
        this.sync(pipelineDb, db);
      }
      finally {
        if(pipelineDb !== db)
          pipelineDb.close();
      }
      for(const id of this.affected) {
        const lanes = this.facts(id);
        if(!lanes.some(l => l.state === "completed")) {
          this.statuses.delete(id);
          continue;
        }
        this.work.taskReads++;
        const task = source.read(id);
        if(!task) {
          this.statuses.delete(id);
          continue;
        }
        const status = this.project(task).status;
        if(status === task.status)
          this.statuses.delete(id);
        else
          this.statuses.set(id, status);
      }
      this.affected.clear();
      return run(this, this.statuses);
    }
    finally {
      if(!source.database)
        db.close();
    }
  }
}
const indexes = new Map<string, TaskCompletionSelection>();
export function taskCompletionSelection(filename: string, pipelineFilename: string) {
  const key = `${filename}:${pipelineFilename}`; let index = indexes.get(key); if(!index) {
    index = new TaskCompletionSelection(filename, pipelineFilename);
    indexes.set(key, index);
    while(indexes.size > 8)
      indexes.delete(indexes.keys().next().value!);
  } return index;
}
