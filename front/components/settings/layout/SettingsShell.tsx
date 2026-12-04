"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Activity, BarChart3, BellRing, Bot, Boxes, Code2, FileUp, GitBranch, Home, Settings2, ShieldCheck } from "lucide-react";
import { MODEL_SERVICE_CONFIGS } from "@/components/settings/models/model-service-config";
import { useI18n } from "@/i18n/I18nProvider";

export function SettingsShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { t } = useI18n();
  const onModelsPage = pathname?.startsWith("/settings/models");
  const onCodeRepositoriesPage = pathname?.startsWith("/settings/code-repositories");
  const onGitAccountsPage = pathname?.startsWith("/settings/git-accounts") || pathname?.startsWith("/settings/git/accounts");
  const onGitWorkspacePage = pathname?.startsWith("/settings/git");
  const onAgentProvidersPage = pathname?.startsWith("/settings/agents");
  const onUsagePage = pathname?.startsWith("/settings/usage");
  const onUploadsPage = pathname?.startsWith("/settings/uploads");
  const onAdminPage = pathname?.startsWith("/settings/admin");
  const onAdminHealthPage = pathname === "/settings/admin/health";
  const onAdminAgentProvidersPage = pathname?.startsWith("/settings/admin/agents");
  const onAdminPushPage = pathname?.startsWith("/settings/admin/push");
  const currentService = MODEL_SERVICE_CONFIGS.find((item) => item.href === pathname);

  return (
    <main className={`mx-auto min-h-screen max-w-7xl px-6 ${onAdminHealthPage ? "pb-9 pt-[72px] lg:pt-9" : "py-9"}`}>
      <nav className="mb-8 flex flex-wrap items-center gap-1 rounded-xl border border-[var(--border)] bg-white/80 px-2 py-1.5 text-[12px] text-[var(--muted-foreground)] shadow-sm">
        <Link href="/settings" className="inline-flex items-center gap-1 rounded-md px-2 py-1 hover:bg-[var(--muted)] hover:text-[var(--foreground)]">
          <Home size={14} />
          {t("settings.title")}
        </Link>
        {pathname?.startsWith("/settings/knowledge") && <><span>/</span><span className="px-2 font-semibold">知识工作区设置</span></>}
        {onModelsPage && (
          <>
            <span>/</span>
            <Link href="/settings/models" className="inline-flex items-center gap-1 rounded-md px-2 py-1 hover:bg-[var(--muted)] hover:text-[var(--foreground)]">
              <Boxes size={14} />
              {t("models.title")}
            </Link>
          </>
        )}
        {onCodeRepositoriesPage && (
          <>
            <span>/</span>
            <span className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-semibold text-black"><Code2 size={14} />{t("settings.codeRepository")}</span>
          </>
        )}
        {onGitAccountsPage && (
          <>
            <span>/</span>
            <span className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-semibold text-black"><GitBranch size={14} />{t("settings.gitAccounts")}</span>
          </>
        )}
        {onGitWorkspacePage && !onGitAccountsPage && (
          <>
            <span>/</span>
            <span className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-semibold text-black"><GitBranch size={14} />Git 管理</span>
          </>
        )}
        {onAgentProvidersPage && (
          <>
            <span>/</span>
            <span className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-semibold text-black"><Bot size={14} />第三方代理</span>
          </>
        )}
        {onUsagePage && (
          <>
            <span>/</span>
            <span className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-semibold text-black"><BarChart3 size={14}/>流量统计</span>
          </>
        )}
        {onUploadsPage && (
          <>
            <span>/</span>
            <span className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-semibold text-black"><FileUp size={14}/>我的上传</span>
          </>
        )}
        {onAdminPage && (
          <>
            <span>/</span>
            <span className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-semibold text-black"><ShieldCheck size={14}/>管理配置</span>
          </>
        )}
        {onAdminAgentProvidersPage && (
          <>
            <span>/</span>
            <span className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-semibold text-black"><Bot size={14}/>第三方代理</span>
          </>
        )}
        {onAdminPushPage && (
          <>
            <span>/</span>
            <span className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-semibold text-black"><BellRing size={14}/>推送模块</span>
          </>
        )}
        {onAdminHealthPage && (
          <>
            <span>/</span>
            <span aria-current="page" className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-semibold text-black"><Activity size={14} />系统健康度</span>
          </>
        )}
        {currentService && (
          <>
            <span>/</span>
            <span className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-semibold text-black">{t(currentService.titleKey)}</span>
          </>
        )}
      </nav>
      {children}
    </main>
  );
}

export function SettingsPageHeader({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  const { t } = useI18n();

  return (
    <div className="mb-8 flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="font-serif text-[28px] font-semibold leading-tight tracking-tight">{title}</h1>
        <p className="mt-2 max-w-3xl text-[13px] leading-relaxed text-[var(--muted-foreground)]">{description}</p>
      </div>
      {action === null ? null : action ?? (
        <button className="inline-flex h-9 items-center gap-2 rounded-md border border-[var(--border)] bg-white px-3 text-[12px] text-[var(--muted-foreground)]">
          <Settings2 size={14} />
          {t("common.tour")}
        </button>
      )}
    </div>
  );
}
