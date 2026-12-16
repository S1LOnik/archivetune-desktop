import React from 'react';

export interface RouteErrorBoundaryProps {
  children: React.ReactNode;
  resetKey?: unknown;
  onGoHome?: () => void;
  onReload?: () => void;
}

interface RouteErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

/**
 * Isolates route-level render errors so a crash in one page does not unmount the entire app shell.
 */
export class RouteErrorBoundary extends React.Component<
  RouteErrorBoundaryProps,
  RouteErrorBoundaryState
> {
  constructor(props: RouteErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: unknown): RouteErrorBoundaryState {
    const errorMessage =
      error instanceof Error && error.message
        ? error.message
        : typeof error === 'string' && error
          ? error
          : 'An unexpected rendering error occurred.';
    return { hasError: true, errorMessage };
  }

  componentDidCatch(error: unknown, info?: React.ErrorInfo) {
    console.error('[RouteErrorBoundary] Caught route render error:', error, info?.componentStack ?? '');
  }

  componentDidUpdate(prevProps: RouteErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: '' });
    }
  }

  private handleGoHome = () => {
    this.setState({ hasError: false, errorMessage: '' });
    if (this.props.onGoHome) {
      this.props.onGoHome();
      return;
    }
    if (typeof window !== 'undefined' && window.location) {
      window.location.hash = '#/';
    }
  };

  private handleReload = () => {
    this.setState({ hasError: false, errorMessage: '' });
    if (this.props.onReload) {
      this.props.onReload();
      return;
    }
    if (typeof window !== 'undefined' && window.location?.reload) {
      window.location.reload();
    }
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        role="alert"
        className="flex flex-col items-center justify-center min-h-[60vh] p-8 text-center"
      >
        <div className="max-w-md w-full rounded-2xl bg-surface-container-high border border-outline-variant/25 p-6 shadow-lg space-y-4">
          <div className="space-y-1.5">
            <h2 className="text-lg font-semibold text-on-surface">
              Something went wrong in this view
            </h2>
            <p className="text-sm text-on-surface-variant break-words">
              {this.state.errorMessage}
            </p>
          </div>
          <div className="flex items-center justify-center gap-3 pt-1">
            <button
              type="button"
              onClick={this.handleGoHome}
              className="px-4 py-2 rounded-xl text-sm font-medium bg-primary text-on-primary hover:opacity-90 transition-opacity"
            >
              Go Home
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="px-4 py-2 rounded-xl text-sm font-medium bg-surface-container-highest text-on-surface hover:opacity-90 transition-opacity"
            >
              Reload
            </button>
          </div>
        </div>
      </div>
    );
  }
}

export default RouteErrorBoundary;
