import { Component, ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'An unexpected application error occurred.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('SAJVIXO ErrorBoundary caught:', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-[#FAF8F4] dark:bg-[#141311] p-6 text-[#181715] dark:text-[#F4F0E8]">
          <div className="max-w-md w-full rounded-2xl border border-[#E5DFD3] dark:border-[#2C2924] bg-white dark:bg-[#1B1916] p-6 text-center shadow-lg">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-400">
              <AlertTriangle className="h-6 w-6" aria-hidden="true" />
            </div>
            <h1 className="mt-4 font-serif text-2xl font-medium">
              Workspace paused safely
            </h1>
            <p className="mt-2 text-xs leading-relaxed text-[#6B655D] dark:text-[#A39B8E] break-words">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-5 inline-flex items-center gap-2 rounded-lg bg-[#181715] dark:bg-[#C29B57] px-4 py-2 text-xs font-medium text-[#FAF8F4] dark:text-[#141311] hover:opacity-90"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Reload SAJVIXO
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
