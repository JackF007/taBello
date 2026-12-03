import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ArrowLeft, FileMusic } from 'lucide-react';
import { Button } from '@/components/ui/button';

const NotFound = () => {
  const location = useLocation();

  useEffect(() => {
    console.error('404 Error: User attempted to access non-existent route:', location.pathname);
  }, [location.pathname]);

  return (
    <div className="max-w-lg mx-auto px-6 py-24">
      <div className="panel p-10 text-center space-y-4">
        <FileMusic className="h-10 w-10 mx-auto text-gh-orange" aria-hidden />
        <h1 className="text-4xl">Page not found</h1>
        <p className="text-sm text-muted-foreground">We couldn't find that screen in TaBello.</p>
        <Button asChild className="btn-fire rounded-full px-6">
          <Link to="/">
            <ArrowLeft className="h-4 w-4 mr-1.5" /> Back to Transcribe
          </Link>
        </Button>
      </div>
    </div>
  );
};

export default NotFound;
