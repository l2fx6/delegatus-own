import { expect, test } from "bun:test";

import { roleParamDescription, roleParamLabel, roleParamOptionLabel } from "@/components/builderCopy";
import { translate } from "@/lib/i18n";
import { ROLE_DEFAULTS } from "@/lib/roles/defaults";

test("workload controls have localized copy for every role while keeping selector values", () => {
  const expected = {
    en: {
      label: "Workload",
      description: "Memory planning for merge gates and browser screenshot campaigns.",
      options: ["Standard", "Merge gate", "Browser screenshots"],
    },
    uk: {
      label: "Навантаження",
      description: "Планування пам’яті для перевірок злиття та кампаній зі знімками екрана браузера.",
      options: ["Стандартне", "Перевірка злиття", "Знімки екрана браузера"],
    },
  } as const;
  const values = ["standard", "merge-gate", "browser-screenshots"] as const;

  for (const role of ROLE_DEFAULTS) {
    const parameter = role.parameters.find(({ key }) => key === "workload");
    expect(parameter?.kind).toBe("select");
    if (!parameter || parameter.kind !== "select") throw new Error(`${role.id} has no workload selector`);

    for (const locale of ["en", "uk"] as const) {
      const t = (key: Parameters<typeof translate>[1]) => translate(locale, key);
      expect(roleParamLabel(t, role.id, parameter)).toBe(expected[locale].label);
      expect(roleParamDescription(t, role.id, parameter)).toBe(expected[locale].description);
      expect(parameter.options).toEqual(values);
      expect(values.map((value) => roleParamOptionLabel(t, role.id, parameter.key, value))).toEqual(expected[locale].options);
    }
  }
});
