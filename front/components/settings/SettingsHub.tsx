"use client";

import Link from "next/link";
import { BarChart3, Bot, Brain, ChevronRight, Code2, Database, FileUp, GitBranch, KeyRound, MessageSquare, Network, Palette, Settings2, ShieldCheck, type LucideIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { getAuthStatus } from "@/lib/auth-api";
import { activeModel, activeProfile, serviceConfigured, type Catalog, type ServiceName } from "@/lib/settings-types";
import { useI18n } from "@/i18n/I18nProvider";
import type { TranslationKey } from "@/i18n/dictionaries";

const cards: Array<{ id: string; titleKey?: TranslationKey; descKey?: TranslationKey; title?: string; description?: string; icon: LucideIcon; href: string }> = [
  { id: "appearance", titleKey: "settings.appearance", descKey: "settings.appearanceDesc", icon: Palette, href: "/settings" },
  { id: "network", titleKey: "settings.network", descKey: "settings.networkDesc", icon: Network, href: "/settings" },
  { id: "models", titleKey: "settings.models", descKey: "settings.modelsDesc", icon: Bot, href: "/settings/models" },
  { id: "knowledge", titleKey: "settings.knowledgeBase", descKey: "settings.knowledgeBaseDesc", icon: Database, href: "/settings/knowledge" },
  { id: "code-repository", titleKey: "settings.codeRepository", descKey: "settings.codeRepositoryDesc", icon: Code2, href: "/settings/code-repositories" },
  { id: "git-accounts", titleKey: "settings.gitAccounts", descKey: "settings.gitAccountsDesc", icon: GitBranch, href: "/settings/git-accounts" },
  { id: "chat", titleKey: "settings.chat", descKey: "settings.chatDesc", icon: MessageSquare, href: "/settings" },
  { id: "usage", titleKey: "settings.usage", descKey: "settings.usageDesc", icon: BarChart3, href: "/settings/usage" },
  { id: "uploads", title: "我的上传", description: "查看已保存的绘图、已发送的附件和文本提取。", icon: FileUp, href: "/settings/uploads" },
  { id: "account-security", title: "账号安全", description: "验证当前密码后修改登录密码，修改完成将退出所有登录会话。", icon: KeyRound, href: "/settings/account" },
  { id: "memory", titleKey: "nav.memory", descKey: "settings.memoryDesc", icon: Brain, href: "/settings" },
];

const statusItems: Array<{ labelKey: TranslationKey; service?: ServiceName }> = [
  { labelKey: "settings.backend" },
  { labelKey: "models.llm", service: "llm" },
  { labelKey: "models.embedding", service: "embedding" },
  { labelKey: "models.search", service: "search" },
];

export function SettingsHub({ catalog }: { catalog: Catalog | null }) {
  const { language, setLanguage, t } = useI18n();
  const [isAdmin, setIsAdmin] = useState(false);

  useEffect(() => {
    void getAuthStatus().then((status) => setIsAdmin(status.is_admin === true)).catch(() => setIsAdmin(false));
  }, []);

  return (
    <section className="min-w-0">
      <div className="mb-9 flex items-start justify-between gap-4">
        <div>
          <h1 className="font-serif text-[28px] font-semibold leading-tight tracking-tight">{t("settings.title")}</h1>
          <p className="mt-2 text-[13px] text-[var(--muted-foreground)]">{t("settings.description")}</p>
        </div>
        <button className="inline-flex h-9 items-center gap-2 rounded-md border border-[var(--border)] bg-white px-3 text-[12px] text-[var(--muted-foreground)]">
          <Settings2 size={14} />
          {t("common.tour")}
        </button>
      </div>

      <div className="mb-5 flex flex-wrap gap-x-7 gap-y-3 rounded-2xl border border-[var(--border)] bg-white px-5 py-4 shadow-sm">
        {statusItems.map((item) => {
          const ready = item.service ? Boolean(catalog && serviceConfigured(catalog, item.service)) : Boolean(catalog);
          return (
            <div key={item.labelKey} className="inline-flex items-center gap-2 text-[12px]">
              <span className={`h-2 w-2 rounded-full ${ready ? "bg-emerald-500" : "bg-zinc-300"}`} />
              <span className="font-medium text-black">{t(item.labelKey)}</span>
              <span className="text-[var(--muted-foreground)]">{statusText(catalog, item.service, t)}</span>
            </div>
          );
        })}
      </div>

      <section className="mb-6 rounded-2xl border border-[var(--border)] bg-white p-5 shadow-sm">
        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_220px] md:items-center">
          <div>
            <h2 className="text-[15px] font-semibold">{t("settings.language")}</h2>
            <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--muted-foreground)]">{t("settings.languageDesc")}</p>
          </div>
          <select
            value={language}
            onChange={(event) => void setLanguage(event.target.value === "en-US" ? "en-US" : "zh-CN")}
            className="h-10 rounded-md border border-[var(--border)] bg-white px-3 text-[13px]"
          >
            <option value="zh-CN">中文</option>
            <option value="en-US">English</option>
          </select>
        </div>
      </section>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {cards.map((card) => {
          const Icon = card.icon;
          return (
          <Link key={card.id} href={card.href} className="group flex min-h-[158px] flex-col justify-between rounded-2xl border border-[var(--border)] bg-white p-5 shadow-sm transition hover:-translate-y-0.5 hover:border-blue-200 hover:shadow-md">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <Icon size={19} strokeWidth={1.6} className="text-[var(--muted-foreground)]" />
                  <h2 className="text-[15px] font-semibold leading-snug">{card.titleKey ? t(card.titleKey) : card.title}</h2>
                </div>
                <ChevronRight size={18} className="text-[var(--muted-foreground)] transition group-hover:translate-x-0.5 group-hover:text-blue-600" />
              </div>
              <p className="text-[12.5px] leading-relaxed text-[var(--muted-foreground)]">{card.descKey ? t(card.descKey) : card.description}</p>
            </Link>
          );
        })}
        {isAdmin && <><Link href="/settings/admin" className="group flex min-h-[158px] flex-col justify-between rounded-2xl border border-violet-200 bg-white p-5 shadow-sm transition hover:-translate-y-0.5 hover:border-violet-300 hover:shadow-md"><div className="flex items-start justify-between gap-3"><div className="flex items-center gap-3"><ShieldCheck size={19} strokeWidth={1.6} className="text-violet-600" /><h2 className="text-[15px] font-semibold leading-snug">管理配置</h2></div><ChevronRight size={18} className="text-[var(--muted-foreground)] transition group-hover:translate-x-0.5 group-hover:text-violet-600" /></div><p className="text-[12.5px] leading-relaxed text-[var(--muted-foreground)]">管理用户、项目访问范围、历史会话与全员流量。</p></Link><Link href="/settings/admin/uploads" className="group flex min-h-[158px] flex-col justify-between rounded-2xl border border-violet-200 bg-white p-5 shadow-sm transition hover:-translate-y-0.5 hover:border-violet-300 hover:shadow-md"><div className="flex items-start justify-between gap-3"><div className="flex items-center gap-3"><FileUp size={19} strokeWidth={1.6} className="text-violet-600" /><h2 className="text-[15px] font-semibold leading-snug">上传管理</h2></div><ChevronRight size={18} className="text-[var(--muted-foreground)] transition group-hover:translate-x-0.5 group-hover:text-violet-600" /></div><p className="text-[12.5px] leading-relaxed text-[var(--muted-foreground)]">按用户、类型和文件名筛选查看聊天附件与文本提取。</p></Link></>}
      </div>
    </section>
  );
}

function statusText(catalog: Catalog | null, service: ServiceName | undefined, t: (key: TranslationKey) => string) {
  if (!catalog) return t("common.checking");
  if (!service) return t("common.online");
  if (!serviceConfigured(catalog, service)) return t("common.notSet");
  if (service === "search") return activeProfile(catalog, service)?.provider || t("common.configured");
  return activeModel(catalog, service)?.model || t("common.configured");
}
