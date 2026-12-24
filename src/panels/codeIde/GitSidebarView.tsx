import React from 'react';
import { GitBranch, Sparkles, X } from 'lucide-react';
import type { GitStatusSummary } from '../../../shared/types';
import { getApi } from '../../lib/ipc';

interface Props {
  gitStatus: GitStatusSummary | null;
  setGitStatus: (st: GitStatusSummary) => void;
  gitBusy: boolean;
  setGitBusy: (busy: boolean) => void;
  commitMessage: string;
  setCommitMessage: (msg: string) => void;
  gitNotice: string;
  setGitNotice: (msg: string) => void;
  selectedDiffFile: string;
  setSelectedDiffFile: (rel: string) => void;
  selectedDiffText: string;
  setSelectedDiffText: (text: string) => void;
  workspacePath?: string;
  onOpenFile: (absPath: string, relPath: string, name: string) => void;
}

export const GitSidebarView: React.FC<Props> = ({
  gitStatus,
  setGitStatus,
  gitBusy,
  setGitBusy,
  commitMessage,
  setCommitMessage,
  gitNotice,
  setGitNotice,
  selectedDiffFile,
  setSelectedDiffFile,
  selectedDiffText,
  setSelectedDiffText,
  workspacePath,
  onOpenFile,
}) => {
  const api = getApi();

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-2.5 text-xs">
      {!gitStatus?.isRepo ? (
        <div className="text-zinc-500 text-center py-8">
          Not a Git repository. Initialize with <code className="font-mono text-zinc-300">git init</code> in the terminal.
        </div>
      ) : (
        <>
          <div className="flex items-center justify-between gap-1">
            <span className="font-mono text-[11px] text-emerald-300 flex items-center gap-1">
              <GitBranch className="w-3 h-3" />
              {gitStatus.branch}
            </span>
            <button
              onClick={async () => {
                setGitBusy(true);
                setGitNotice('');
                try {
                  await api.gitStage([]);
                  setGitStatus(await api.getGitStatus());
                } catch (err) {
                  setGitNotice(err instanceof Error ? err.message : 'Unable to stage files.');
                } finally {
                  setGitBusy(false);
                }
              }}
              disabled={gitBusy || gitStatus.changedCount === 0}
              className="px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-zinc-200 text-[10px]"
            >
              Stage All
            </button>
          </div>

          {/* Commit Box + AI Commit Message Generator */}
          <div className="space-y-1.5 p-2 rounded-lg bg-[#0b0f18] border border-zinc-800">
            <textarea
              aria-label="Commit message"
              rows={2}
              value={commitMessage}
              onChange={(e) => setCommitMessage(e.target.value)}
              placeholder="Commit message (e.g. feat: ...)"
              className="w-full px-2 py-1 rounded bg-[#080b12] border border-zinc-800 text-xs text-zinc-100 placeholder:text-zinc-600 resize-none focus:outline-none focus:border-zinc-600"
            />
            <div className="flex items-center gap-1.5">
              <button
                onClick={async () => {
                  setGitBusy(true);
                  setGitNotice('');
                  try {
                    const res = await api.gitGenerateCommitMsg();
                    if (res.ok && res.message) setCommitMessage(res.message);
                    else setGitNotice(res.error || 'Unable to draft commit message.');
                  } catch (err) {
                    setGitNotice(err instanceof Error ? err.message : 'Unable to draft commit message.');
                  } finally {
                    setGitBusy(false);
                  }
                }}
                disabled={gitBusy || gitStatus.changedCount === 0}
                className="flex-1 py-1 px-2 rounded bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-zinc-200 text-[11px] flex items-center justify-center gap-1"
                title="Ask Ollama to draft a Conventional Commit message from your diff"
              >
                <Sparkles className="w-3 h-3" />
                AI Msg
              </button>
              <button
                onClick={async () => {
                  if (!commitMessage.trim()) return;
                  setGitBusy(true);
                  setGitNotice('');
                  try {
                    if (!gitStatus.stagedFiles || gitStatus.stagedFiles.length === 0) {
                      await api.gitStage([]);
                    }
                    const res = await api.gitCommit(commitMessage);
                    setGitNotice(res.ok ? 'Committed cleanly.' : res.output);
                    if (res.ok) setCommitMessage('');
                    setGitStatus(await api.getGitStatus());
                  } catch (err) {
                    setGitNotice(err instanceof Error ? err.message : 'Commit failed.');
                  } finally {
                    setGitBusy(false);
                  }
                }}
                disabled={gitBusy || !commitMessage.trim() || gitStatus.changedCount === 0}
                className="flex-1 py-1 px-2 rounded bg-zinc-200 hover:bg-white disabled:opacity-40 text-zinc-950 text-[11px] font-medium"
              >
                Commit
              </button>
            </div>
            {gitNotice && <div className="text-[10px] text-zinc-400 break-words">{gitNotice}</div>}
          </div>

          {/* Changed Files List */}
          {gitStatus.changedCount === 0 ? (
            <div className="text-zinc-500 text-center py-4">Working tree clean.</div>
          ) : (
            <div className="space-y-1">
              {Object.entries(gitStatus.files).map(([rel, code]) => {
                const isStaged = Boolean(gitStatus.stagedFiles?.includes(rel));
                return (
                  <div
                    key={rel}
                    className="flex items-center justify-between gap-1.5 px-2 py-1 rounded-md bg-[#111520] border border-zinc-800/80 hover:border-zinc-700"
                  >
                    <button
                      onClick={async () => {
                        setSelectedDiffFile(rel);
                        const d = await api.getGitDiff(rel, isStaged);
                        setSelectedDiffText(d);
                        const abs = `${workspacePath}\\${rel.replace(/\//g, '\\')}`;
                        onOpenFile(abs, rel, rel.split('/').pop() || rel);
                      }}
                      className="min-w-0 flex-1 text-left flex items-center gap-1.5"
                    >
                      <span
                        className={`text-[10px] font-mono font-semibold shrink-0 ${
                          isStaged
                            ? 'text-emerald-400'
                            : code.includes('?')
                              ? 'text-sky-400'
                              : 'text-amber-300'
                        }`}
                      >
                        {code === '??' ? 'U' : code}
                      </span>
                      <span className="font-mono text-[11px] text-zinc-200 truncate">{rel}</span>
                    </button>
                    <button
                      disabled={gitBusy}
                      onClick={async () => {
                        setGitBusy(true);
                        setGitNotice('');
                        try {
                          if (isStaged) await api.gitUnstage([rel]);
                          else await api.gitStage([rel]);
                          setGitStatus(await api.getGitStatus());
                        } catch (err) {
                          setGitNotice(err instanceof Error ? err.message : 'Unable to update file staging.');
                        } finally {
                          setGitBusy(false);
                        }
                      }}
                      className={`px-1.5 py-0.5 rounded text-[10px] shrink-0 disabled:opacity-40 ${
                        isStaged
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-300'
                      }`}
                      title={isStaged ? 'Unstage file' : 'Stage file'}
                    >
                      {isStaged ? 'Staged' : '+ Stage'}
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {selectedDiffFile && selectedDiffText && (
            <div className="rounded-lg bg-[#080b12] border border-zinc-800 p-2 space-y-1">
              <div className="flex items-center justify-between text-[10px] text-zinc-400 font-mono">
                <span className="truncate">{selectedDiffFile}</span>
                <button onClick={() => setSelectedDiffText('')} className="hover:text-white">
                  <X className="w-3 h-3" />
                </button>
              </div>
              <pre className="text-[10px] font-mono text-zinc-300 overflow-x-auto max-h-40 whitespace-pre">
                {selectedDiffText.slice(0, 2600)}
              </pre>
            </div>
          )}
        </>
      )}
    </div>
  );
};
