import { keepUserSafetyChoices, SAFETY_PRESET_INFO } from '../../shared/safetyPresets';
import React, { useState } from 'react';
import {
  Brain,
  Check,
  Cloud,
  Copy,
  Download,
  Link2,
  Loader2,
  Package,
  Plug,
  Plus,
  ScrollText,
  Shield,
  Sliders,
  Trash2,
  Unplug,
  Upload,
  X,
} from 'lucide-react';
import type {
  ConnectorConfig,
  MCPServerConfig,
  PermissionPolicy,
  SafetyPreset,
} from '../../shared/types';
import {
  BUILTIN_AGENT_PACKS,
  buildSafetyPreset,
  MCP_TEMPLATES,
  SYSTEM_PROMPT_PRESETS,
} from '../../shared/defaults';
import { estimateVramUsageGB } from '../../shared/models';
import { useApp } from '../context/AppContext';
import { StageBadge } from '../components/StageBadge';
import { getApi } from '../lib/ipc';
import {
  DraftField,
  httpUrlError,
  isValidHttpUrl,
  optionalHttpUrlError,
  useConfirmClick,
} from '../components/dialogHelpers';

type SettingsTab = 'safety' | 'brain' | 'mcp' | 'connectors';

const TAB_IDS: SettingsTab[] = ['safety', 'brain', 'mcp', 'connectors'];

function regexError(pattern: string): string | null {
  if (!pattern.trim()) return null;
  try {
    new RegExp(pattern.trim(), 'i');
    return null;
  } catch (err) {
    return `Invalid regex: ${err instanceof Error ? err.message : String(err)}`;
  }
}

export const PermissionsPanel: React.FC = () => {
  const { config, updateConfig, tools, auditLogs, refreshAuditLogs, ollamaStatus } = useApp();
  const api = getApi();
  const { pending: pendingConfirm, confirm } = useConfirmClick();

  const [tab, setTab] = useState<SettingsTab>('safety');
  const [newPrefix, setNewPrefix] = useState('');
  const [newBlockedCmd, setNewBlockedCmd] = useState('');
  const [connectingMcp, setConnectingMcp] = useState<string | null>(null);
  const [mcpErrors, setMcpErrors] = useState<Record<string, string>>({});
  const [mcpFormError, setMcpFormError] = useState('');
  const [copiedLangChain, setCopiedLangChain] = useState(false);
  const [savingKey, setSavingKey] = useState(false);
  const [keyMsg, setKeyMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [packTone, setPackTone] = useState<'ok' | 'err'>('ok');
  const [packBusy, setPackBusy] = useState<string | null>(null);

  // Add MCP form
  const [mcpName, setMcpName] = useState('');
  const [mcpTransport, setMcpTransport] = useState<'stdio' | 'http'>('stdio');
  const [mcpCommand, setMcpCommand] = useState('npx');
  const [mcpArgs, setMcpArgs] = useState('-y @modelcontextprotocol/server-memory');
  const [mcpUrl, setMcpUrl] = useState('http://127.0.0.1:8080/mcp');

  // Add Connector form
  const [connName, setConnName] = useState('');
  const [connType, setConnType] = useState<ConnectorConfig['type']>('webhook');
  const [connEndpoint, setConnEndpoint] = useState('');
  const [cloudKeyInput, setCloudKeyInput] = useState('');
  const [packMsg, setPackMsg] = useState('');
  const [connError, setConnError] = useState('');

  if (!config) return null;

  const vramEst = estimateVramUsageGB(4.9, config.numCtx);

  const handlePreset = async (preset: SafetyPreset) => {
    await updateConfig((c) => ({
      ...c,
      safety: { ...buildSafetyPreset(preset, c.workspacePath), ...keepUserSafetyChoices(c.safety) },
    }));
  };

  const handleToolPolicy = async (toolName: string, policy: PermissionPolicy) => {
    await updateConfig((c) => ({
      ...c,
      safety: {
        ...c.safety,
        toolPolicies: { ...c.safety.toolPolicies, [toolName]: policy },
      },
    }));
  };

  const handleAddMcp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mcpName.trim()) {
      setMcpFormError('Give the server a name.');
      return;
    }
    if (config.mcpServers.some((s) => s.name.toLowerCase() === mcpName.trim().toLowerCase())) {
      setMcpFormError(`A server named "${mcpName.trim()}" already exists.`);
      return;
    }
    if (mcpTransport === 'stdio' && !mcpCommand.trim()) {
      setMcpFormError('Enter the command that starts the server (e.g. npx, uvx, python).');
      return;
    }
    if (mcpTransport === 'http') {
      const urlErr = httpUrlError(mcpUrl);
      if (urlErr) {
        setMcpFormError(urlErr);
        return;
      }
    }
    setMcpFormError('');
    const item: MCPServerConfig = {
      id: `mcp-${Date.now()}`,
      name: mcpName.trim(),
      description: mcpTransport === 'stdio' ? `${mcpCommand} ${mcpArgs}` : mcpUrl,
      transport: mcpTransport,
      command: mcpTransport === 'stdio' ? mcpCommand.trim() : undefined,
      args: mcpTransport === 'stdio' ? mcpArgs.trim().split(/\s+/).filter(Boolean) : undefined,
      url: mcpTransport === 'http' ? mcpUrl.trim() : undefined,
      enabled: true,
      status: 'disconnected',
    };
    await updateConfig((c) => ({ ...c, mcpServers: [...c.mcpServers, item] }));
    setMcpName('');
  };

  const handleConnectMcp = async (srv: MCPServerConfig) => {
    setConnectingMcp(srv.id);
    setMcpErrors(({ [srv.id]: _drop, ...rest }) => rest);
    try {
      await api.mcpConnect({ ...srv, enabled: true });
    } catch (err) {
      setMcpErrors((prev) => ({
        ...prev,
        [srv.id]: err instanceof Error ? err.message : String(err),
      }));
    } finally {
      setConnectingMcp(null);
    }
  };

  const handleDisconnectMcp = async (srvId: string) => {
    try {
      await api.mcpDisconnect(srvId);
    } catch (err) {
      setMcpErrors((prev) => ({
        ...prev,
        [srvId]: err instanceof Error ? err.message : String(err),
      }));
    }
  };

  const handleRemoveMcp = async (srv: MCPServerConfig) => {
    // Stop the server process first so removing it from config doesn't orphan it.
    if (srv.status === 'connected' || srv.status === 'connecting') {
      try {
        await api.mcpDisconnect(srv.id);
      } catch {
        // still remove it from config
      }
    }
    await updateConfig((c) => ({
      ...c,
      mcpServers: c.mcpServers.filter((x) => x.id !== srv.id),
    }));
  };

  const onTabKeyDown = (e: React.KeyboardEvent) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const idx = TAB_IDS.indexOf(tab);
    const next =
      e.key === 'Home'
        ? TAB_IDS[0]
        : e.key === 'End'
          ? TAB_IDS[TAB_IDS.length - 1]
          : TAB_IDS[(idx + (e.key === 'ArrowRight' ? 1 : -1) + TAB_IDS.length) % TAB_IDS.length];
    setTab(next);
    (e.currentTarget.querySelector(`[data-tab-id="${next}"]`) as HTMLElement | null)?.focus();
  };

  const addAllowedPrefix = () => {
    const v = newPrefix.trim();
    if (!v) return;
    void updateConfig((c) => ({
      ...c,
      safety: {
        ...c.safety,
        allowedShellPrefixes: Array.from(new Set([...c.safety.allowedShellPrefixes, v])),
      },
    }));
    setNewPrefix('');
  };

  const runPackAction = async (
    key: string,
    action: () => Promise<{ ok: boolean; text: string }>
  ) => {
    setPackBusy(key);
    try {
      const res = await action();
      setPackTone(res.ok ? 'ok' : 'err');
      setPackMsg(res.text);
    } catch (err) {
      setPackTone('err');
      setPackMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setPackBusy(null);
    }
  };

  const blockedPatternError = regexError(newBlockedCmd);
  const addBlockedPattern = () => {
    const v = newBlockedCmd.trim();
    if (!v || regexError(v)) return;
    void updateConfig((c) => ({
      ...c,
      safety: {
        ...c.safety,
        blockedShellPatterns: Array.from(new Set([...c.safety.blockedShellPatterns, v])),
      },
    }));
    setNewBlockedCmd('');
  };

  const handleAddConnector = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!connName.trim()) {
      setConnError('Give the connector a name.');
      return;
    }
    const needsUrl = connType === 'webhook' || connType === 'rest_api' || connType === 'langchain_serve';
    if (needsUrl && connEndpoint.trim() && !isValidHttpUrl(connEndpoint)) {
      setConnError('This connector type needs a full http:// or https:// URL.');
      return;
    }
    setConnError('');
    const next: ConnectorConfig = {
      id: `conn-${Date.now()}`,
      name: connName.trim(),
      type: connType,
      enabled: true,
      endpoint: connEndpoint.trim() || undefined,
      description: `${connType} integration`,
    };
    await updateConfig((c) => ({ ...c, connectors: [...c.connectors, next] }));
    setConnName('');
    setConnEndpoint('');
  };

  const langChainPythonExport = `from langchain_ollama import ChatOllama
from langchain_core.prompts import ChatPromptTemplate

llm = ChatOllama(
    model="${config.activeModel}",
    base_url="${config.ollamaBaseUrl}",
    temperature=${config.temperature},
    num_ctx=${config.numCtx},
)

prompt = ChatPromptTemplate.from_messages([
    ("system", """${config.systemPrompt.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"""),
    ("human", "{input}"),
])

chain = prompt | llm
print(chain.invoke({"input": "Hello from Otto + LangChain!"}).content)
`;

  return (
    <div className="@container flex-1 min-h-0 flex flex-col bg-[#0e131e] overflow-hidden">
      {/* Sub-navigation Tabs */}
      <div
        role="tablist"
        aria-label="Permissions sections"
        onKeyDown={onTabKeyDown}
        className="px-3 py-2 border-b border-slate-800/80 bg-[#101624] flex flex-wrap items-center gap-1.5 shrink-0"
      >
        {[
          { id: 'safety', label: 'Safety & Permissions', icon: Shield, color: 'text-rose-400' },
          { id: 'brain', label: 'System Prompt & Brain', icon: Brain, color: 'text-indigo-400' },
          { id: 'mcp', label: `MCP Plugins (${config.mcpServers.length})`, icon: Plug, color: 'text-emerald-400' },
          { id: 'connectors', label: 'LangChain & Connectors', icon: Link2, color: 'text-cyan-400' },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              role="tab"
              data-tab-id={item.id}
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              onClick={() => setTab(item.id as SettingsTab)}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 border transition ${
                active
                  ? 'bg-slate-800 text-white border-slate-600 shadow-sm'
                  : 'bg-transparent text-slate-400 border-transparent hover:bg-slate-800/50 hover:text-slate-200'
              }`}
            >
              <Icon className={`w-3.5 h-3.5 ${item.color}`} />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab Contents */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
        {/* TAB 1: SAFETY & PERMISSIONS */}
        {tab === 'safety' && (
          <>
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  How much Otto asks before acting
                </h3>
              </div>
              <div className="grid grid-cols-1 @2xl:grid-cols-3 gap-2.5">
                {(
                  [
                    {
                      id: 'strict',
                      title: SAFETY_PRESET_INFO.strict.title,
                      desc: SAFETY_PRESET_INFO.strict.desc,
                      accent: 'emerald',
                    },
                    {
                      id: 'balanced',
                      title: `${SAFETY_PRESET_INFO.balanced.title} (recommended)`,
                      desc: SAFETY_PRESET_INFO.balanced.desc,
                      accent: 'sky',
                    },
                    {
                      id: 'autonomous',
                      title: SAFETY_PRESET_INFO.autonomous.title,
                      desc: SAFETY_PRESET_INFO.autonomous.desc,
                      accent: 'amber',
                    },
                  ] as const
                ).map((p) => {
                  const active = config.safety.preset === p.id;
                  return (
                    <button
                      key={p.id}
                      aria-pressed={active}
                      onClick={() => void handlePreset(p.id)}
                      className={`text-left p-3 rounded-xl border transition ${
                        active
                          ? 'bg-indigo-500/15 border-indigo-500/60 ring-1 ring-indigo-500/30'
                          : 'bg-[#121826] border-slate-800 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-white">{p.title}</span>
                        {active && <Check className="w-3.5 h-3.5 text-indigo-400" />}
                      </div>
                      <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">{p.desc}</p>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Core Guardrail Toggles */}
            <section className="rounded-xl bg-[#121826] border border-slate-800 p-3.5 grid grid-cols-1 @lg:grid-cols-2 gap-3 text-xs">
              {[
                { key: 'sandboxToWorkspace', label: 'Sandbox file access to workspace root' },
                { key: 'requireApprovalForWrite', label: 'Require approval before editing/writing files' },
                { key: 'requireApprovalForShell', label: 'Require approval for non-allowlisted shell commands' },
                { key: 'requireApprovalForNetwork', label: 'Require approval for web_fetch / HTTP requests' },
                { key: 'allowInlineCode', label: 'Run one-line code without asking (python -c, node -e)' },
              ].map((item) => (
                <label key={item.key} className="flex items-center gap-2 cursor-pointer text-slate-200">
                  <input
                    type="checkbox"
                    checked={Boolean(config.safety[item.key as keyof typeof config.safety] ?? item.key === 'allowInlineCode')}
                    onChange={(e) =>
                      void updateConfig((c) => ({
                        ...c,
                        safety: { ...c.safety, [item.key]: e.target.checked },
                      }))
                    }
                    className="accent-rose-500"
                  />
                  <span>{item.label}</span>
                </label>
              ))}
            </section>

            {/* Shell Allowlist / Blocklist */}
            <section className="grid grid-cols-1 @2xl:grid-cols-2 gap-3">
              <div className="rounded-xl bg-[#121826] border border-slate-800 p-3 space-y-2">
                <div className="text-xs font-semibold text-emerald-300">Allowlisted Shell Prefixes</div>
                <form
                  className="flex gap-1.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    addAllowedPrefix();
                  }}
                >
                  <input
                    value={newPrefix}
                    onChange={(e) => setNewPrefix(e.target.value)}
                    placeholder="e.g. pytest, cargo check"
                    aria-label="New allowlisted shell prefix"
                    className="flex-1 min-w-0 px-2 py-1 rounded bg-[#090d16] border border-slate-700 text-xs font-mono text-slate-100"
                  />
                  <button
                    type="submit"
                    disabled={!newPrefix.trim()}
                    className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs"
                  >
                    Add
                  </button>
                </form>
                <div className="flex flex-wrap gap-1 max-h-28 overflow-y-auto">
                  {config.safety.allowedShellPrefixes.length === 0 && (
                    <span className="text-[11px] text-slate-500">No allowlisted prefixes.</span>
                  )}
                  {config.safety.allowedShellPrefixes.map((p) => (
                    <span
                      key={p}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/30 text-[11px] font-mono text-emerald-200 max-w-full"
                    >
                      <span className="truncate">{p}</span>
                      <button
                        type="button"
                        aria-label={`Remove allowlisted prefix ${p}`}
                        title="Remove"
                        onClick={() =>
                          void updateConfig((c) => ({
                            ...c,
                            safety: {
                              ...c.safety,
                              allowedShellPrefixes: c.safety.allowedShellPrefixes.filter((x) => x !== p),
                            },
                          }))
                        }
                      >
                        <X className="w-3 h-3 hover:text-rose-300" />
                      </button>
                    </span>
                  ))}
                </div>
              </div>

              <div className="rounded-xl bg-[#121826] border border-slate-800 p-3 space-y-2">
                <div className="text-xs font-semibold text-rose-300">Blocked Command Patterns (Regex)</div>
                <form
                  className="flex gap-1.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    addBlockedPattern();
                  }}
                >
                  <input
                    value={newBlockedCmd}
                    onChange={(e) => setNewBlockedCmd(e.target.value)}
                    placeholder="e.g. drop\\s+database"
                    aria-label="New blocked command regex"
                    aria-invalid={blockedPatternError ? true : undefined}
                    className={`flex-1 min-w-0 px-2 py-1 rounded bg-[#090d16] border text-xs font-mono text-slate-100 ${
                      blockedPatternError ? 'border-rose-500/70' : 'border-slate-700'
                    }`}
                  />
                  <button
                    type="submit"
                    disabled={!newBlockedCmd.trim() || Boolean(blockedPatternError)}
                    className="px-2.5 py-1 rounded bg-rose-600 hover:bg-rose-500 disabled:opacity-40 text-white text-xs"
                  >
                    Block
                  </button>
                </form>
                {blockedPatternError && (
                  <div role="alert" className="text-[10px] text-rose-300">
                    {blockedPatternError}
                  </div>
                )}
                <div className="flex flex-wrap gap-1 max-h-28 overflow-y-auto">
                  {config.safety.blockedShellPatterns.map((p) => (
                    <span
                      key={p}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-500/10 border border-rose-500/30 text-[10px] font-mono text-rose-200 max-w-full"
                    >
                      <span className="truncate">{p}</span>
                      <button
                        type="button"
                        aria-label={`Remove blocked pattern ${p}`}
                        title={pendingConfirm === `blk:${p}` ? 'Click again to remove this guardrail' : 'Remove'}
                        onClick={() =>
                          confirm(`blk:${p}`, () =>
                            void updateConfig((c) => ({
                              ...c,
                              safety: {
                                ...c.safety,
                                blockedShellPatterns: c.safety.blockedShellPatterns.filter((x) => x !== p),
                              },
                            }))
                          )
                        }
                        className={pendingConfirm === `blk:${p}` ? 'text-white bg-rose-600 rounded px-1' : ''}
                      >
                        {pendingConfirm === `blk:${p}` ? (
                          <span className="text-[9px] font-sans">Remove?</span>
                        ) : (
                          <X className="w-3 h-3 hover:text-white" />
                        )}
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            </section>

            <section className="rounded-xl bg-[#121826] border border-slate-800 p-3.5 space-y-1.5 text-xs">
              <label className="flex items-center gap-2 cursor-pointer font-semibold text-slate-200">
                <input
                  type="checkbox"
                  checked={config.safety.lockCommands === true}
                  onChange={(e) => void updateConfig((c) => ({ ...c, safety: { ...c.safety, lockCommands: e.target.checked } }))}
                  className="accent-rose-500"
                />
                <span>Lock commands to the project folder</span>
                <StageBadge stage="preview" />
              </label>
              <p className="text-[11px] text-slate-400">
                Your system stops Otto's commands from changing anything outside your project. They can still read files and use the internet, but cannot commit to Git or install programs globally.{' '}
                {/Windows/i.test(navigator.userAgent)
                  ? 'The first command in a big project takes a few seconds longer, and programs built in the project stay limited while this is on.'
                  : /Linux/i.test(navigator.userAgent)
                    ? 'This needs the bubblewrap package. Programs the commands start cannot open windows while this is on.'
                    : 'Programs that make their own sandbox, such as Chrome or swift build, may not start while this is on.'}
              </p>
            </section>

            {/* Secrets */}
            <section className="rounded-xl bg-[#121826] border border-slate-800 p-3.5 space-y-1.5 text-xs">
              <label htmlFor="command-secrets" className="font-semibold text-slate-200">
                Secrets commands may use
              </label>
              <p className="text-[11px] text-slate-400">
                Otto hides API keys and passwords in your environment from the commands it runs. List names to share, such as GITHUB_TOKEN.
              </p>
              <input
                id="command-secrets"
                key={(config.safety.commandSecrets ?? []).join(',')}
                defaultValue={(config.safety.commandSecrets ?? []).join(', ')}
                placeholder="None"
                spellCheck={false}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
                onBlur={(e) => {
                  const names = [...new Set(e.target.value.split(/[\s,;]+/).filter(Boolean))];
                  if (names.join() === (config.safety.commandSecrets ?? []).join()) return;
                  void updateConfig((c) => ({ ...c, safety: { ...c.safety, commandSecrets: names } }));
                }}
                className="w-full px-2 py-1 rounded bg-[#090d16] border border-slate-700 text-xs font-mono text-slate-100"
              />
            </section>

            {/* Per-Tool Permission Matrix */}
            <section className="rounded-xl bg-[#121826] border border-slate-800 p-3.5 space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Per-Tool Permissions
              </h3>
              <div className="grid grid-cols-1 @2xl:grid-cols-2 gap-1.5 max-h-60 overflow-y-auto pr-1">
                {tools.map((t) => {
                  const cur = config.safety.toolPolicies[t.name] ?? t.defaultPolicy;
                  return (
                    <div
                      key={t.id}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#0a0f19] border border-slate-800/80 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-mono text-slate-200 truncate">{t.name}</div>
                        <div className="text-[10px] text-slate-500 uppercase">{t.category}</div>
                      </div>
                      <select
                        value={cur}
                        aria-label={`Permission for ${t.name}`}
                        onChange={(e) => void handleToolPolicy(t.name, e.target.value as PermissionPolicy)}
                        className={`px-2 py-0.5 rounded border text-[11px] font-medium ${
                          cur === 'allow'
                            ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                            : cur === 'deny'
                              ? 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                              : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                        }`}
                      >
                        <option value="allow" className="bg-slate-900">Allow</option>
                        <option value="ask" className="bg-slate-900">Ask</option>
                        <option value="deny" className="bg-slate-900">Deny</option>
                      </select>
                    </div>
                  );
                })}
                {tools.length === 0 && (
                  <div className="text-[11px] text-slate-500 py-2">Loading tools...</div>
                )}
              </div>
            </section>

            {/* Safety Audit Log */}
            <section className="rounded-xl bg-[#121826] border border-slate-800 p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                  <ScrollText className="w-3.5 h-3.5" />
                  Safety Audit Log ({auditLogs.length})
                </h3>
                <button
                  type="button"
                  disabled={auditLogs.length === 0}
                  onClick={() =>
                    confirm('audit', () => {
                      void api
                        .clearAuditLogs()
                        .catch(() => undefined)
                        .then(() => refreshAuditLogs());
                    })
                  }
                  className={`text-[11px] disabled:opacity-40 ${
                    pendingConfirm === 'audit'
                      ? 'px-2 py-0.5 rounded bg-rose-600 text-white'
                      : 'text-slate-400 hover:text-rose-300'
                  }`}
                >
                  {pendingConfirm === 'audit' ? 'Click again to clear' : 'Clear Log'}
                </button>
              </div>
              <div className="max-h-44 overflow-y-auto space-y-1 text-[11px] font-mono">
                {auditLogs.length === 0 ? (
                  <div className="text-slate-500 font-sans">No tool actions logged yet.</div>
                ) : (
                  auditLogs.slice(0, 40).map((log) => (
                    <div
                      key={log.id}
                      className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-[#090d16] border border-slate-800/60"
                    >
                      <span className="text-slate-500 shrink-0">
                        {new Date(log.timestamp).toLocaleTimeString()}
                      </span>
                      <span className="text-indigo-300 shrink-0">{log.action}</span>
                      <span className="text-slate-400 truncate flex-1">{log.reason}</span>
                      <span
                        className={`uppercase text-[10px] shrink-0 ${
                          log.decision === 'blocked' || log.decision === 'asked_denied'
                            ? 'text-rose-400'
                            : 'text-emerald-400'
                        }`}
                      >
                        {log.decision}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </section>
          </>
        )}

        {/* TAB 2: SYSTEM PROMPT & BRAIN / 8GB MODULATION */}
        {tab === 'brain' && (
          <div className="space-y-4">
            <section className="rounded-xl bg-[#121826] border border-slate-800 p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  System Prompt
                </h3>
                <div className="flex flex-wrap gap-1">
                  {SYSTEM_PROMPT_PRESETS.map((p) => {
                    const isCurrent = config.systemPrompt === p.prompt;
                    const armed = pendingConfirm === `preset:${p.id}`;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        aria-pressed={isCurrent}
                        title={
                          armed
                            ? 'Click again to replace your current system prompt'
                            : `Replace the system prompt with the "${p.name}" preset`
                        }
                        onClick={() => {
                          if (isCurrent) return;
                          // Presets overwrite a possibly hand-written prompt: confirm first.
                          confirm(`preset:${p.id}`, () =>
                            void updateConfig((c) => ({ ...c, systemPrompt: p.prompt }))
                          );
                        }}
                        className={`px-2 py-0.5 rounded text-[11px] transition ${
                          armed
                            ? 'bg-amber-600 text-white'
                            : isCurrent
                              ? 'bg-indigo-600/40 text-indigo-100 border border-indigo-500/50'
                              : 'bg-slate-800 hover:bg-indigo-600 text-slate-200'
                        }`}
                      >
                        {armed ? `Replace with ${p.name}?` : p.name}
                      </button>
                    );
                  })}
                </div>
              </div>
              <DraftField
                multiline
                rows={6}
                value={config.systemPrompt}
                onCommit={(v) => void updateConfig((c) => ({ ...c, systemPrompt: v }))}
                aria-label="System prompt"
                className="w-full p-3 rounded-xl bg-[#080c14] border border-slate-700 text-xs text-slate-100 leading-relaxed focus:outline-none focus:border-indigo-500 resize-y"
              />
            </section>

            <section className="rounded-xl bg-[#121826] border border-slate-800 p-3.5 space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
                  <Sliders className="w-3.5 h-3.5 text-indigo-400" />
                  Ollama Inference & 8GB VRAM Tuning
                </h3>
                <span
                  className={`font-mono text-[11px] px-2 py-0.5 rounded ${
                    vramEst.status === 'safe'
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : vramEst.status === 'tight'
                        ? 'bg-amber-500/15 text-amber-300'
                        : 'bg-rose-500/15 text-rose-300'
                  }`}
                >
                  Est. 7B/8B VRAM @ {config.numCtx} ctx: ~{vramEst.totalGB} GB
                </span>
              </div>

              <div className="grid grid-cols-1 @2xl:grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="text-slate-400">Ollama API Base URL</span>
                  <DraftField
                    value={config.ollamaBaseUrl}
                    validate={httpUrlError}
                    onCommit={(v) =>
                      void updateConfig((c) => ({ ...c, ollamaBaseUrl: v.trim().replace(/\/+$/, '') }))
                    }
                    placeholder="http://127.0.0.1:11434"
                    spellCheck={false}
                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#080c14] border border-slate-700 font-mono text-slate-100 focus:outline-none focus:border-indigo-500"
                  />
                </label>

                <label className="space-y-1">
                  <span className="text-slate-400">Context Window (`num_ctx`): {config.numCtx}</span>
                  <select
                    value={config.numCtx}
                    onChange={(e) =>
                      void updateConfig((c) => ({ ...c, numCtx: Number(e.target.value) }))
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#080c14] border border-slate-700 text-slate-100"
                  >
                    {![2048, 4096, 8192, 12288, 16384, 32768, 65536, 131072].includes(config.numCtx) && (
                      <option value={config.numCtx}>{config.numCtx} (custom)</option>
                    )}
                    <option value={2048}>2048 (2K — Ultra-low VRAM / fastest)</option>
                    <option value={4096}>4096 (4K — Great for 8GB + Whisper CUDA)</option>
                    <option value={8192}>8192 (8K — Recommended 8GB VRAM sweet spot)</option>
                    <option value={12288}>12288 (12K — Extended 8GB / 4B-8B)</option>
                    <option value={16384}>16384 (16K — Best for 3B/4B models)</option>
                    <option value={32768}>32768 (32K — May spill KV cache to system RAM)</option>
                    <option value={65536}>65536 (64K — Hybrid GPU + system RAM)</option>
                    <option value={131072}>131072 (128K — Large context / RAM offload)</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-slate-400">Temperature ({config.temperature.toFixed(2)})</span>
                  <input
                    type="range"
                    min={0}
                    max={1.2}
                    step={0.05}
                    value={config.temperature}
                    onChange={(e) =>
                      void updateConfig((c) => ({ ...c, temperature: Number(e.target.value) }))
                    }
                    className="w-full accent-indigo-500"
                  />
                </label>

                <label className="space-y-1">
                  <span className="text-slate-400">Max Tool Steps / Turn ({config.safety.maxToolStepsPerTurn})</span>
                  <input
                    type="range"
                    min={1}
                    max={15}
                    step={1}
                    value={config.safety.maxToolStepsPerTurn}
                    onChange={(e) =>
                      void updateConfig((c) => ({
                        ...c,
                        safety: { ...c.safety, maxToolStepsPerTurn: Number(e.target.value) },
                      }))
                    }
                    className="w-full accent-violet-500"
                  />
                </label>
              </div>
            </section>

            {/* Dual-Model Routing & Intelligence Modulators */}
            <section className="rounded-xl bg-[#121826] border border-slate-800 p-3.5 space-y-3 text-xs">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-fuchsia-300">
                Small-Model Intelligence Modulators (8GB VRAM Optimization)
              </h3>
              <div className="grid grid-cols-1 @2xl:grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="text-slate-400">Fast Router / Voice Model (3B-4B)</span>
                  <DraftField
                    value={config.intelligence.fastModel}
                    validate={(v) => (v.trim() ? null : 'Model tag is required.')}
                    onCommit={(v) =>
                      void updateConfig((c) => ({
                        ...c,
                        intelligence: { ...c.intelligence, fastModel: v.trim() },
                      }))
                    }
                    list="installed-models-list"
                    spellCheck={false}
                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#080c14] border border-slate-700 font-mono text-slate-100 focus:outline-none focus:border-indigo-500"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-slate-400">Smart Specialist Model (7B-8B)</span>
                  <DraftField
                    value={config.intelligence.smartModel}
                    validate={(v) => (v.trim() ? null : 'Model tag is required.')}
                    onCommit={(v) =>
                      void updateConfig((c) => ({
                        ...c,
                        intelligence: { ...c.intelligence, smartModel: v.trim() },
                      }))
                    }
                    list="installed-models-list"
                    spellCheck={false}
                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#080c14] border border-slate-700 font-mono text-slate-100 focus:outline-none focus:border-indigo-500"
                  />
                </label>
                <datalist id="installed-models-list">
                  {ollamaStatus.installedModels.map((m) => (
                    <option key={m.name} value={m.name} />
                  ))}
                </datalist>
              </div>
              <div className="grid grid-cols-1 @lg:grid-cols-2 gap-2 pt-1">
                {[
                  { key: 'graphRagEnabled', label: 'Inject Graphify GraphRAG subgraphs into every turn' },
                  { key: 'planActVerify', label: 'Plan-Act-Verify structured reasoning discipline' },
                  { key: 'jsonToolRepair', label: 'Auto-repair fenced/XML tool calls for 7B/8B models' },
                  { key: 'injectWorkspaceTree', label: 'Ground prompt with live workspace file tree' },
                  { key: 'dualModelRouting', label: 'Enable Dual-Model Routing (fast vs smart split)' },
                  { key: 'extractEpisodicMemory', label: 'Auto-save user preferences into Graphify memory' },
                ].map((opt) => (
                  <label key={opt.key} className="flex items-center gap-2 cursor-pointer text-slate-200">
                    <input
                      type="checkbox"
                      checked={Boolean(
                        config.intelligence[opt.key as keyof typeof config.intelligence]
                      )}
                      onChange={(e) =>
                        void updateConfig((c) => ({
                          ...c,
                          intelligence: { ...c.intelligence, [opt.key]: e.target.checked },
                        }))
                      }
                      className="accent-fuchsia-500"
                    />
                    <span>{opt.label}</span>
                  </label>
                ))}
              </div>
            </section>
          </div>
        )}

        {/* TAB 3: MCP PLUGINS */}
        {tab === 'mcp' && (
          <div className="space-y-4">
            {/* Quick MCP Templates */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-slate-400 mr-1">Quick Add Template:</span>
              {MCP_TEMPLATES.map((tpl) => {
                const added = config.mcpServers.some(
                  (s) => s.name.toLowerCase() === tpl.name.toLowerCase()
                );
                return (
                  <button
                    key={tpl.name}
                    type="button"
                    disabled={added}
                    title={added ? `${tpl.name} is already in your list` : tpl.description}
                    onClick={() =>
                      void updateConfig((c) =>
                        // Re-check inside the updater so a quick double-click can't add it twice.
                        c.mcpServers.some((s) => s.name.toLowerCase() === tpl.name.toLowerCase())
                          ? c
                          : {
                              ...c,
                              mcpServers: [
                                ...c.mcpServers,
                                { ...tpl, id: `mcp-${Date.now()}`, status: 'disconnected' },
                              ],
                            }
                      )
                    }
                    className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-emerald-600/30 border border-slate-700 hover:border-emerald-500/40 text-xs text-slate-200 transition disabled:opacity-40 disabled:hover:bg-slate-800 disabled:hover:border-slate-700 disabled:cursor-default"
                  >
                    {added ? `✓ ${tpl.name}` : `+ ${tpl.name}`}
                  </button>
                );
              })}
            </div>

            {/* Configured MCP Server Cards */}
            <div className="space-y-2.5">
              {config.mcpServers.length === 0 && (
                <div className="rounded-xl border border-dashed border-slate-700 p-4 text-xs text-slate-400 text-center">
                  No MCP servers yet. Add one from a template above or with the form below.
                </div>
              )}
              {config.mcpServers.map((srv) => (
                <div
                  key={srv.id}
                  className="rounded-xl bg-[#121826] border border-slate-800 p-3.5 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-semibold text-white break-all">{srv.name}</span>
                        <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                          {srv.transport}
                        </span>
                        <span
                          className={`text-[10px] px-2 py-0.5 rounded-full border ${
                            srv.status === 'connected'
                              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                              : srv.status === 'error'
                                ? 'bg-rose-500/15 text-rose-300 border-rose-500/35'
                                : 'bg-slate-800 text-slate-400 border-slate-700'
                          }`}
                        >
                          {srv.status || 'disconnected'}
                        </span>
                      </div>
                      <div
                        className="text-xs font-mono text-slate-400 mt-0.5 truncate"
                        title={
                          srv.transport === 'stdio'
                            ? `${srv.command} ${(srv.args || []).join(' ')}`
                            : srv.url
                        }
                      >
                        {srv.transport === 'stdio'
                          ? `${srv.command} ${(srv.args || []).join(' ')}`
                          : srv.url}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {srv.status === 'connected' ? (
                        <button
                          type="button"
                          onClick={() => void handleDisconnectMcp(srv.id)}
                          className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-rose-500/20 text-slate-200 hover:text-rose-200 text-xs flex items-center gap-1"
                        >
                          <Unplug className="w-3.5 h-3.5" />
                          Disconnect
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleConnectMcp(srv)}
                          disabled={connectingMcp === srv.id}
                          className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 disabled:cursor-wait text-white text-xs font-medium flex items-center gap-1"
                        >
                          {connectingMcp === srv.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Plug className="w-3.5 h-3.5" />
                          )}
                          {connectingMcp === srv.id ? 'Connecting...' : 'Connect'}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={connectingMcp === srv.id}
                        onClick={() => confirm(`mcp:${srv.id}`, () => void handleRemoveMcp(srv))}
                        aria-label={`Remove MCP server ${srv.name}`}
                        title={
                          pendingConfirm === `mcp:${srv.id}`
                            ? 'Click again to remove'
                            : 'Remove server (disconnects it first)'
                        }
                        className={`rounded-lg text-xs flex items-center gap-1 disabled:opacity-40 ${
                          pendingConfirm === `mcp:${srv.id}`
                            ? 'px-2 py-1 bg-rose-600 text-white'
                            : 'p-1.5 bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300'
                        }`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        {pendingConfirm === `mcp:${srv.id}` && 'Remove?'}
                      </button>
                    </div>
                  </div>

                  {(mcpErrors[srv.id] || srv.lastError) && (
                    <div className="text-xs text-rose-400 break-words">
                      Error: {mcpErrors[srv.id] || srv.lastError}
                    </div>
                  )}

                  {srv.discoveredTools && srv.discoveredTools.length > 0 && (
                    <div className="flex flex-wrap gap-1 pt-1 border-t border-slate-800/80">
                      {srv.discoveredTools.map((dt) => (
                        <span
                          key={dt.name}
                          className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/25"
                        >
                          {dt.name}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>

            {/* Add Custom MCP Server Form */}
            <form
              onSubmit={handleAddMcp}
              className="rounded-xl bg-[#121826] border border-slate-800 p-3.5 space-y-2.5 text-xs"
            >
              <div className="font-semibold text-emerald-300 flex items-center gap-1.5">
                <Plus className="w-3.5 h-3.5" /> Add Custom MCP Plugin
              </div>
              <div className="grid grid-cols-1 @2xl:grid-cols-3 gap-2">
                <input
                  value={mcpName}
                  onChange={(e) => {
                    setMcpName(e.target.value);
                    setMcpFormError('');
                  }}
                  placeholder="Server Name (e.g. GitHub MCP)"
                  aria-label="MCP server name"
                  className="px-2.5 py-1.5 rounded-lg bg-[#080c14] border border-slate-700 text-slate-100"
                />
                <select
                  value={mcpTransport}
                  aria-label="MCP transport"
                  onChange={(e) => {
                    setMcpTransport(e.target.value as 'stdio' | 'http');
                    setMcpFormError('');
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-[#080c14] border border-slate-700 text-slate-100"
                >
                  <option value="stdio">stdio (local command)</option>
                  <option value="http">HTTP JSON-RPC</option>
                </select>
                {mcpTransport === 'stdio' ? (
                  <input
                    value={mcpCommand}
                    onChange={(e) => {
                      setMcpCommand(e.target.value);
                      setMcpFormError('');
                    }}
                    placeholder="Command (e.g. npx, uvx, python)"
                    aria-label="MCP server command"
                    className="px-2.5 py-1.5 rounded-lg bg-[#080c14] border border-slate-700 font-mono text-slate-100"
                  />
                ) : (
                  <input
                    value={mcpUrl}
                    onChange={(e) => {
                      setMcpUrl(e.target.value);
                      setMcpFormError('');
                    }}
                    placeholder="http://127.0.0.1:8080/mcp"
                    aria-label="MCP server URL"
                    className="px-2.5 py-1.5 rounded-lg bg-[#080c14] border border-slate-700 font-mono text-slate-100"
                  />
                )}
              </div>
              {mcpTransport === 'stdio' && (
                <input
                  value={mcpArgs}
                  onChange={(e) => setMcpArgs(e.target.value)}
                  placeholder="Arguments (space-separated)"
                  aria-label="MCP server arguments"
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#080c14] border border-slate-700 font-mono text-slate-100"
                />
              )}
              {mcpFormError && (
                <div role="alert" className="text-[11px] text-rose-300">
                  {mcpFormError}
                </div>
              )}
              <button
                type="submit"
                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-medium"
              >
                Add MCP Server
              </button>
            </form>
          </div>
        )}

        {/* TAB 4: CONNECTORS, HYBRID CLOUD, AGENT PACKS & LANGCHAIN */}
        {tab === 'connectors' && (
          <div className="space-y-4">
            {/* Hybrid Cloud Escalation (OS-encrypted safeStorage API key) */}
            <section className="rounded-xl bg-[#12151d] border border-zinc-800 p-3.5 space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-zinc-100 flex items-center gap-1.5">
                    <Cloud className="w-4 h-4 text-zinc-400" />
                    Hybrid Cloud Fallback (Optional)
                  </h3>
                  <p className="text-[11px] text-zinc-400">
                    Stay 95% local on Ollama and escalate complex turns to OpenAI, Anthropic, Gemini, or OpenRouter. Keys are encrypted via Windows DPAPI safeStorage.
                  </p>
                </div>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.cloud.enabled}
                    onChange={(e) =>
                      void updateConfig((c) => ({
                        ...c,
                        cloud: { ...c.cloud, enabled: e.target.checked },
                      }))
                    }
                    className="accent-zinc-200"
                  />
                  <span className="text-zinc-200 font-medium">Enable</span>
                </label>
              </div>

              <div className="grid grid-cols-1 @2xl:grid-cols-3 gap-2.5">
                <label className="space-y-1">
                  <span className="text-zinc-400">Provider</span>
                  <select
                    value={config.cloud.provider}
                    onChange={(e) => {
                      const p = e.target.value as typeof config.cloud.provider;
                      const defaults: Record<string, { url: string; model: string }> = {
                        openai: { url: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
                        anthropic: { url: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-20250514' },
                        gemini: { url: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash' },
                        openrouter: { url: 'https://openrouter.ai/api/v1', model: 'anthropic/claude-sonnet-4' },
                        custom: { url: config.cloud.baseUrl, model: config.cloud.model },
                      };
                      void updateConfig((c) => ({
                        ...c,
                        cloud: { ...c.cloud, provider: p, baseUrl: defaults[p].url, model: defaults[p].model },
                      }));
                    }}
                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#0a0c10] border border-zinc-800 text-zinc-100"
                  >
                    <option value="openai">OpenAI</option>
                    <option value="anthropic">Anthropic</option>
                    <option value="gemini">Google Gemini</option>
                    <option value="openrouter">OpenRouter</option>
                    <option value="custom">Custom OpenAI-Compatible</option>
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-zinc-400">Cloud Model</span>
                  <DraftField
                    value={config.cloud.model}
                    validate={(v) => (v.trim() ? null : 'Model name is required.')}
                    onCommit={(v) =>
                      void updateConfig((c) => ({
                        ...c,
                        cloud: { ...c.cloud, model: v.trim() },
                      }))
                    }
                    spellCheck={false}
                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#0a0c10] border border-zinc-800 font-mono text-zinc-100 focus:outline-none focus:border-zinc-500"
                  />
                </label>
                <div className="space-y-1">
                  <span className="text-zinc-400 block">
                    API Key {config.cloud.hasApiKey ? '(Encrypted & Saved)' : '(Not Set)'}
                  </span>
                  <form
                    className="flex gap-1.5"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const key = cloudKeyInput.trim();
                      if (!key || savingKey) return;
                      setSavingKey(true);
                      setKeyMsg(null);
                      try {
                        const res = await api.setCloudApiKey(key);
                        setCloudKeyInput('');
                        setKeyMsg(
                          res.ok
                            ? { ok: true, text: 'API key encrypted and saved.' }
                            : { ok: false, text: 'Could not save the key (OS encryption unavailable?).' }
                        );
                      } catch (err) {
                        setKeyMsg({
                          ok: false,
                          text: `Save failed: ${err instanceof Error ? err.message : String(err)}`,
                        });
                      } finally {
                        setSavingKey(false);
                      }
                    }}
                  >
                    <input
                      type="password"
                      autoComplete="off"
                      value={cloudKeyInput}
                      onChange={(e) => setCloudKeyInput(e.target.value)}
                      placeholder={config.cloud.hasApiKey ? '•••••••••••• (paste to replace)' : 'Paste API key...'}
                      aria-label="Cloud provider API key"
                      className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-[#0a0c10] border border-zinc-800 font-mono text-zinc-100"
                    />
                    <button
                      type="submit"
                      disabled={!cloudKeyInput.trim() || savingKey}
                      className="px-2.5 py-1.5 rounded-lg bg-zinc-200 hover:bg-white disabled:opacity-40 disabled:cursor-not-allowed text-zinc-950 font-medium shrink-0 flex items-center gap-1"
                    >
                      {savingKey && <Loader2 className="w-3 h-3 animate-spin" />}
                      Save
                    </button>
                    {config.cloud.hasApiKey && (
                      <button
                        type="button"
                        disabled={savingKey}
                        onClick={() =>
                          confirm('cloudkey', () => {
                            setSavingKey(true);
                            api
                              .setCloudApiKey('')
                              .then((res) =>
                                setKeyMsg(
                                  res.hasApiKey
                                    ? { ok: false, text: 'Could not remove the saved key.' }
                                    : { ok: true, text: 'Saved API key removed.' }
                                )
                              )
                              .catch((err: unknown) =>
                                setKeyMsg({
                                  ok: false,
                                  text: `Remove failed: ${err instanceof Error ? err.message : String(err)}`,
                                })
                              )
                              .finally(() => setSavingKey(false));
                          })
                        }
                        title="Delete the saved API key"
                        className={`px-2 py-1.5 rounded-lg shrink-0 text-[11px] ${
                          pendingConfirm === 'cloudkey'
                            ? 'bg-rose-600 text-white'
                            : 'bg-zinc-800 hover:bg-rose-500/20 text-zinc-300 hover:text-rose-200'
                        }`}
                      >
                        {pendingConfirm === 'cloudkey' ? 'Remove?' : 'Remove'}
                      </button>
                    )}
                  </form>
                  {keyMsg && (
                    <div
                      role="status"
                      className={`text-[10px] ${keyMsg.ok ? 'text-emerald-300' : 'text-rose-300'}`}
                    >
                      {keyMsg.text}
                    </div>
                  )}
                </div>
              </div>
            </section>

            {/* Shareable .simpleagent.json Agent Packs */}
            <section className="rounded-xl bg-[#12151d] border border-zinc-800 p-3.5 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-zinc-100 flex items-center gap-1.5">
                    <Package className="w-4 h-4 text-zinc-400" />
                    Shareable Agent Packs (.simpleagent.json)
                  </h3>
                  <p className="text-[11px] text-zinc-400">
                    Export or import complete bundles of persona, system prompt, custom tools, MCP servers, and safety presets.
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={packBusy !== null}
                    onClick={() =>
                      void runPackAction('export', async () => {
                        const res = await api.exportAgentPack();
                        return res.ok
                          ? { ok: true, text: `Exported pack to ${res.path}` }
                          : { ok: true, text: 'Export cancelled.' };
                      })
                    }
                    className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-200 border border-zinc-700 flex items-center gap-1"
                  >
                    {packBusy === 'export' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Download className="w-3.5 h-3.5" />
                    )}
                    Export Pack
                  </button>
                  <button
                    type="button"
                    disabled={packBusy !== null}
                    onClick={() =>
                      void runPackAction('import', async () => {
                        const res = await api.importAgentPackFile();
                        return res.ok
                          ? { ok: true, text: 'Imported & applied Agent Pack.' }
                          : res.error
                            ? { ok: false, text: `Import failed: ${res.error}` }
                            : { ok: true, text: 'Import cancelled.' };
                      })
                    }
                    className="px-2.5 py-1 rounded-lg bg-zinc-200 hover:bg-white disabled:opacity-50 text-zinc-950 font-medium flex items-center gap-1"
                  >
                    {packBusy === 'import' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Upload className="w-3.5 h-3.5" />
                    )}
                    Import Pack
                  </button>
                </div>
              </div>

              {packMsg && (
                <div
                  role="status"
                  className={`text-[11px] rounded-lg px-2.5 py-1.5 border break-all ${
                    packTone === 'ok'
                      ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30'
                      : 'text-rose-300 bg-rose-500/10 border-rose-500/30'
                  }`}
                >
                  {packMsg}
                </div>
              )}

              <div className="grid grid-cols-1 @2xl:grid-cols-3 gap-2">
                {BUILTIN_AGENT_PACKS.map((pack) => (
                  <div
                    key={pack.id}
                    className="rounded-lg bg-[#0b0d12] border border-zinc-800 p-2.5 flex flex-col justify-between gap-2"
                  >
                    <div>
                      <div className="font-medium text-zinc-100">{pack.name}</div>
                      <p className="text-[11px] text-zinc-500 mt-0.5 leading-relaxed">
                        {pack.description}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={packBusy !== null}
                      title="Replaces your persona, system prompt and related settings with this pack"
                      onClick={() =>
                        confirm(`pack:${pack.id}`, () =>
                          void runPackAction(`apply:${pack.id}`, async () => {
                            const res = await api.applyAgentPack(pack);
                            return res.ok
                              ? { ok: true, text: `Applied starter pack "${pack.name}".` }
                              : { ok: false, text: `Could not apply "${pack.name}": ${res.error || 'unknown error'}` };
                          })
                        )
                      }
                      className={`w-full py-1 rounded text-[11px] font-medium transition disabled:opacity-50 ${
                        pendingConfirm === `pack:${pack.id}`
                          ? 'bg-amber-600 text-white'
                          : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-200'
                      }`}
                    >
                      {packBusy === `apply:${pack.id}`
                        ? 'Applying...'
                        : pendingConfirm === `pack:${pack.id}`
                          ? 'Click again to replace current setup'
                          : 'Apply Pack'}
                    </button>
                  </div>
                ))}
              </div>
            </section>

            {/* LangChain / LangServe Bridge */}
            <section className="rounded-xl bg-[#121826] border border-slate-800 p-3.5 space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-white">LangChain & LangServe Bridge</h3>
                  <p className="text-[11px] text-slate-400">
                    Connect a local LangServe runnable as an agent tool or export your active Otto brain to LangChain Python.
                  </p>
                </div>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.langchain.enabled}
                    onChange={(e) =>
                      void updateConfig((c) => ({
                        ...c,
                        langchain: { ...c.langchain, enabled: e.target.checked },
                      }))
                    }
                    className="accent-cyan-400"
                  />
                  <span className="text-cyan-300 font-medium">Enable LangServe Tool</span>
                </label>
              </div>

              <div className="grid grid-cols-1 @2xl:grid-cols-2 gap-2.5">
                <label className="space-y-1">
                  <span className="text-slate-400">LangServe Invoke URL</span>
                  <DraftField
                    value={config.langchain.langServeUrl}
                    validate={optionalHttpUrlError}
                    onCommit={(v) =>
                      void updateConfig((c) => ({
                        ...c,
                        langchain: { ...c.langchain, langServeUrl: v.trim() },
                      }))
                    }
                    placeholder="http://127.0.0.1:8000/agent/invoke"
                    spellCheck={false}
                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#080c14] border border-slate-700 font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-slate-400">Orchestration Chain Pattern</span>
                  <select
                    value={config.langchain.chainMode}
                    onChange={(e) =>
                      void updateConfig((c) => ({
                        ...c,
                        langchain: {
                          ...c.langchain,
                          chainMode: e.target.value as typeof c.langchain.chainMode,
                        },
                      }))
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#080c14] border border-slate-700 text-slate-100"
                  >
                    <option value="react_agent">ReAct Tool Agent</option>
                    <option value="graphrag_chain">Graphify GraphRAG Chain</option>
                    <option value="plan_execute">Plan-and-Execute</option>
                    <option value="langserve_remote">Remote LangServe Runnable</option>
                  </select>
                </label>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">LangChain Python Export (`langchain-ollama`)</span>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard
                        .writeText(langChainPythonExport)
                        .then(() => {
                          setCopiedLangChain(true);
                          setTimeout(() => setCopiedLangChain(false), 1500);
                        })
                        .catch(() => setCopiedLangChain(false));
                    }}
                    className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-cyan-300 flex items-center gap-1"
                  >
                    {copiedLangChain ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    {copiedLangChain ? 'Copied!' : 'Copy Snippet'}
                  </button>
                </div>
                <pre className="p-2.5 rounded-lg bg-[#080b10] border border-slate-800 text-[11px] font-mono text-cyan-200 overflow-x-auto">
                  {langChainPythonExport}
                </pre>
              </div>
            </section>

            {/* Connectors List & Creator */}
            <section className="rounded-xl bg-[#121826] border border-slate-800 p-3.5 space-y-3 text-xs">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Active Connectors ({config.connectors.length})
              </h3>
              <div className="space-y-2">
                {config.connectors.length === 0 && (
                  <div className="text-[11px] text-slate-500">
                    No connectors yet. Add a webhook, REST API, notes vault or Git repo below.
                  </div>
                )}
                {config.connectors.map((conn) => (
                  <div
                    key={conn.id}
                    className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-[#090d16] border border-slate-800"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-slate-100">{conn.name}</span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-cyan-500/10 text-cyan-300 border border-cyan-500/25 uppercase">
                          {conn.type}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-400 font-mono truncate">
                        {conn.endpoint || conn.localPath || conn.description}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <input
                        type="checkbox"
                        checked={conn.enabled}
                        aria-label={`Enable connector ${conn.name}`}
                        title={conn.enabled ? 'Enabled' : 'Disabled'}
                        onChange={(e) =>
                          void updateConfig((c) => ({
                            ...c,
                            connectors: c.connectors.map((x) =>
                              x.id === conn.id ? { ...x, enabled: e.target.checked } : x
                            ),
                          }))
                        }
                        className="accent-cyan-400"
                      />
                      <button
                        type="button"
                        aria-label={`Remove connector ${conn.name}`}
                        title={pendingConfirm === `conn:${conn.id}` ? 'Click again to remove' : 'Remove connector'}
                        onClick={() =>
                          confirm(`conn:${conn.id}`, () =>
                            void updateConfig((c) => ({
                              ...c,
                              connectors: c.connectors.filter((x) => x.id !== conn.id),
                            }))
                          )
                        }
                        className={`rounded text-[10px] flex items-center gap-1 ${
                          pendingConfirm === `conn:${conn.id}`
                            ? 'px-1.5 py-1 bg-rose-600 text-white'
                            : 'p-1 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300'
                        }`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        {pendingConfirm === `conn:${conn.id}` && 'Remove?'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <form onSubmit={handleAddConnector} className="grid grid-cols-1 @2xl:grid-cols-4 gap-2 pt-2 border-t border-slate-800">
                <input
                  value={connName}
                  onChange={(e) => {
                    setConnName(e.target.value);
                    setConnError('');
                  }}
                  placeholder="Connector Name"
                  aria-label="Connector name"
                  className="px-2.5 py-1.5 rounded-lg bg-[#080c14] border border-slate-700 text-slate-100"
                />
                <select
                  value={connType}
                  aria-label="Connector type"
                  onChange={(e) => {
                    setConnType(e.target.value as ConnectorConfig['type']);
                    setConnError('');
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-[#080c14] border border-slate-700 text-slate-100"
                >
                  <option value="webhook">Webhook</option>
                  <option value="rest_api">REST API</option>
                  <option value="obsidian_vault">Obsidian / Notes Vault</option>
                  <option value="git_repo">Git Repository</option>
                  <option value="langchain_serve">LangServe Endpoint</option>
                </select>
                <input
                  value={connEndpoint}
                  onChange={(e) => {
                    setConnEndpoint(e.target.value);
                    setConnError('');
                  }}
                  placeholder={
                    connType === 'obsidian_vault' || connType === 'git_repo'
                      ? 'Local folder path'
                      : 'https://...'
                  }
                  aria-label="Connector URL or local path"
                  className="px-2.5 py-1.5 rounded-lg bg-[#080c14] border border-slate-700 font-mono text-slate-100"
                />
                <button
                  type="submit"
                  className="px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white font-medium"
                >
                  Add Connector
                </button>
                {connError && (
                  <div role="alert" className="@2xl:col-span-4 text-[11px] text-rose-300">
                    {connError}
                  </div>
                )}
              </form>
            </section>
          </div>
        )}
      </div>
    </div>
  );
};
