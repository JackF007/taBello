import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, FolderOpen, Home, RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { tabello } from '@/lib/api';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/** Catches unexpected React/alphaTab rendering failures so users always have a clean recovery path. */
class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Unhandled UI error:', error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div role="alert" className="max-w-xl mx-auto px-6 py-20">
        <div className="panel p-8 text-center space-y-4">
          <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-destructive/15 text-destructive">
            <AlertTriangle className="h-6 w-6" />
          </span>
          <h1 className="text-2xl">Something went wrong</h1>
          <p className="text-sm text-muted-foreground">
            {this.state.error.message || 'An unexpected error occurred while rendering this view.'} Your saved projects are safe on disk.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <Button className="btn-fire rounded-full px-5" onClick={() => window.location.reload()}>
              <RotateCw className="h-4 w-4 mr-1.5" /> Reload
            </Button>
            <Button
              variant="outline"
              className="rounded-full px-5"
              onClick={() => {
                this.setState({ error: null });
                window.location.hash = '#/library';
              }}
            >
              <Home className="h-4 w-4 mr-1.5" /> Back to Library
            </Button>
            {tabello && (
              <Button variant="ghost" className="rounded-full px-4" onClick={() => void tabello?.openLogFolder()}>
                <FolderOpen className="h-4 w-4 mr-1.5" /> Show the log
              </Button>
            )}
          </div>
        </div>
      </div>
    );
  }
}

export default ErrorBoundary;
