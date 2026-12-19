import React, { useState } from 'react';
import { Check, HelpCircle, Send, X } from 'lucide-react';
import type { PendingUserQuestion, UserQuestionResponse } from '../../shared/types';

interface AskUserQuestionCardProps {
  question: PendingUserQuestion;
  onRespond: (resp: UserQuestionResponse) => void;
  compact?: boolean;
}

export const AskUserQuestionCard: React.FC<AskUserQuestionCardProps> = ({
  question,
  onRespond,
  compact = false,
}) => {
  const [selected, setSelected] = useState<Record<string, string[]>>({});
  const [customInputs, setCustomInputs] = useState<Record<string, string>>({});

  const toggleOption = (qId: string, label: string, multi?: boolean) => {
    setSelected((prev) => {
      const cur = prev[qId] || [];
      if (multi) {
        return {
          ...prev,
          [qId]: cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label],
        };
      }
      return { ...prev, [qId]: [label] };
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const answers: Record<string, string[]> = {};
    for (const q of question.questions) {
      const picks = [...(selected[q.id] || [])];
      const custom = (customInputs[q.id] || '').trim();
      if (custom) picks.push(custom);
      answers[q.id] = picks;
    }
    onRespond({ answers });
  };

  const hasAnyAnswer = question.questions.some(
    (q) => (selected[q.id]?.length || 0) > 0 || (customInputs[q.id] || '').trim().length > 0
  );

  return (
    <form
      onSubmit={handleSubmit}
      aria-label={question.title || 'Question from the agent'}
      className={`agent-ask-aura rounded-2xl bg-[#0d1320]/95 border text-left space-y-3 shadow-2xl ${
        compact ? 'p-3 text-xs' : 'p-4 text-sm'
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-6 h-6 rounded-lg bg-cyan-500/15 border border-cyan-400/40 flex items-center justify-center shrink-0">
            <HelpCircle className="w-3.5 h-3.5 text-cyan-300" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-semibold text-cyan-200 truncate" title={question.title}>
              {question.title}
            </div>
            <div className="text-[10px] text-zinc-400">
              Waiting for your choice to continue...
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => onRespond({ cancelled: true, answers: {} })}
          className="p-1 rounded hover:bg-zinc-800 text-zinc-400 hover:text-zinc-200 shrink-0"
          title="Skip this question"
          aria-label="Skip this question"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="space-y-3">
        {question.questions.map((item, qIdx) => {
          const picks = selected[item.id] || [];
          return (
            <div key={item.id} role="group" aria-labelledby={`q-${question.id}-${item.id}`} className="space-y-1.5">
              <div id={`q-${question.id}-${item.id}`} className="text-xs font-medium text-zinc-100 break-words">
                {question.questions.length > 1 ? `${qIdx + 1}. ` : ''}
                {item.question}
                {item.multiSelect && (
                  <span className="ml-1.5 text-[10px] text-zinc-400 font-normal">
                    (select multiple)
                  </span>
                )}
              </div>

              {item.options.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {item.options.map((opt, idx) => {
                    const isPicked = picks.includes(opt.label);
                    return (
                      <button
                        key={opt.label}
                        type="button"
                        aria-pressed={isPicked}
                        onClick={() => toggleOption(item.id, opt.label, item.multiSelect)}
                        className={`px-2.5 py-2 rounded-xl border text-left transition flex items-start gap-2 ${
                          isPicked
                            ? 'bg-cyan-500/20 border-cyan-400/60 text-white'
                            : 'bg-[#090d16] hover:bg-zinc-800/80 border-zinc-800 text-zinc-300'
                        }`}
                      >
                        <span
                          className={`w-4 h-4 rounded-md mt-0.5 flex items-center justify-center text-[10px] font-mono shrink-0 border ${
                            isPicked
                              ? 'bg-cyan-400 text-zinc-950 border-cyan-300'
                              : 'bg-zinc-900 text-zinc-400 border-zinc-700'
                          }`}
                        >
                          {isPicked ? <Check className="w-3 h-3" /> : idx + 1}
                        </span>
                        <div className="min-w-0">
                          <div className="text-xs font-medium leading-snug">{opt.label}</div>
                          {opt.description && (
                            <div className="text-[10px] text-zinc-400 mt-0.5 leading-snug">
                              {opt.description}
                            </div>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {item.allowCustom !== false && (
                <input
                  aria-label={`Custom answer for: ${item.question}`}
                  value={customInputs[item.id] || ''}
                  onChange={(e) =>
                    setCustomInputs((prev) => ({ ...prev, [item.id]: e.target.value }))
                  }
                  placeholder="Or type a custom answer..."
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#080b12] border border-zinc-800 focus:border-cyan-500/60 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
                />
              )}
            </div>
          );
        })}
      </div>

      <div className="flex items-center justify-end gap-2 pt-1">
        <button
          type="button"
          onClick={() => onRespond({ cancelled: true, answers: {} })}
          className="px-3 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-400 hover:text-zinc-200 text-xs"
        >
          Skip
        </button>
        <button
          type="submit"
          disabled={!hasAnyAnswer}
          title={hasAnyAnswer ? 'Send your answer to the agent' : 'Pick an option or type an answer first'}
          className="px-3.5 py-1 rounded-lg bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 text-zinc-950 text-xs font-semibold flex items-center gap-1.5 transition"
        >
          <Send className="w-3 h-3" />
          Continue
        </button>
      </div>
    </form>
  );
};
