"use client";

import { FileText } from "lucide-react";

import type { MobileMenuEntry } from "@/components/mobile/MobileMenuSheet";
import type { MobileNav } from "@/components/mobile/mobileNav";
import type { TFunction } from "@/lib/i18n";

/** «Reports» in the phone's board menus, beside «Activity» and «Team»: every
    project's reports in one list. The desktop rail menu links the same page. */
export function reportsMobileMenuEntry(t: TFunction, nav: MobileNav): MobileMenuEntry {
  return { kind: "row", key: "reports", icon: <FileText className="h-[18px] w-[18px]" aria-hidden />, label: t("fork.reports.menu"), testId: "menu-reports", onSelect: () => nav.leave("/reports") };
}
