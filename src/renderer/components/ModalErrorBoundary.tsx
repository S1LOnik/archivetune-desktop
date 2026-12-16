import React from 'react';

interface ModalErrorBoundaryProps {
  children: React.ReactNode;
  onReset?: () => void;
  resetKey?: unknown;
  label?: string;
  fallback?: React.ReactNode;
}

interface ModalErrorBoundaryState {
  hasError: boolean;
}

/**
 * Isolates overlay and modal subtrees so a render or chunk-load failure resets
 * cleanly instead of unmounting the entire application shell.
 */
export class ModalErrorBoundary extends React.Component<
  ModalErrorBoundaryProps,
  ModalErrorBoundaryState
> {
  constructor(props: ModalErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): ModalErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: unknown) {
    const scope = this.props.label ? `[ModalErrorBoundary:${this.props.label}]` : '[ModalErrorBoundary]';
    console.error(`${scope} Caught overlay render error:`, error);
    this.props.onReset?.();
  }

  componentDidUpdate(prevProps: ModalErrorBoundaryProps) {
    if (
      this.state.hasError &&
      (prevProps.resetKey !== this.props.resetKey || prevProps.children !== this.props.children)
    ) {
      this.setState({ hasError: false });
    }
  }

  render() {
    if (this.state.hasError) {
      return this.props.fallback ?? null;
    }
    return this.props.children;
  }
}

export default ModalErrorBoundary;
