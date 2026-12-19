import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface State {
  hasError: boolean;
  message: string;
}

export class PanelErrorBoundary extends React.Component<
  { name?: string; children: React.ReactNode },
  State
> {
  state: State = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, message: error?.message || 'Unexpected render error' };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error(`[Otto UI Error - ${this.props.name || 'panel'}]`, error, info?.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          className="flex-1 min-h-0 flex flex-col items-center justify-center p-6 bg-[var(--sa-bg)] text-center gap-3"
        >
          <div className="w-10 h-10 rounded-xl bg-zinc-900 border border-zinc-800 flex items-center justify-center">
            <AlertTriangle className="w-5 h-5 text-amber-400" />
          </div>
          <div className="space-y-1 max-w-sm">
            <div className="text-sm font-medium text-zinc-100">
              {this.props.name ? `${this.props.name} hit an error` : 'This panel hit an error'}
            </div>
            <div className="text-xs text-zinc-400">
              The rest of Otto is still running. Reload the panel to try again.
            </div>
            <div className="text-[11px] text-zinc-500 font-mono break-all max-h-24 overflow-y-auto">
              {this.state.message}
            </div>
          </div>
          <button
            type="button"
            onClick={() => this.setState({ hasError: false, message: '' })}
            className="px-3 py-1.5 rounded-lg bg-zinc-200 hover:bg-white text-zinc-950 text-xs font-medium flex items-center gap-1.5 transition"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reload Panel
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
