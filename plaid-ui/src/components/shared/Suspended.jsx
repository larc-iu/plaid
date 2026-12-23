import { Component, Suspense } from 'react';
import { useInRouterContext, useLocation } from 'react-router-dom';
import { Loading } from './Loading.jsx';
import { RetryLine } from '../assistant/RetryLine.jsx';
import { ModuleLoadError } from '../../lib/lazyNamed.js';
import { t } from '../../lib/i18n.js';

// A lazy part whose module did not load (see ModuleLoadError) shows a line
// with Reload where the part would be. Any other error goes on up as before.
// Reload is the page's own, so what is unsaved elsewhere on the page gets the
// browser's question first, from the screens' `beforeunload` guards.
//
// The line goes when the address changes, so a person who moves on sees the
// next screen. It goes by state, never by a `key`, which would remount what is
// below on every navigation. React.lazy keeps the failure, so coming back to
// the same part shows the line again until the page is reloaded.
class NotLoaded extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null, at: props.at };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  static getDerivedStateFromProps(props, state) {
    return props.at === state.at ? null : { error: null, at: props.at };
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (!(error instanceof ModuleLoadError)) throw error;
    return (
      <div className="py-4">
        <RetryLine
          note={t('This part of the page could not be loaded.')}
          label={t('Reload')}
          onRetry={() => window.location.reload()}
        />
      </div>
    );
  }
}

const AtAddress = ({ children }) => {
  const { pathname, search } = useLocation();
  return <NotLoaded at={pathname + search}>{children}</NotLoaded>;
};

// The boundary around a lazily loaded screen or tab: the same "Loading…" line
// the lists show while a chunk downloads, or `fallback`, and the line above when
// it fails.
export const Suspended = ({ children, fallback = <Loading /> }) => {
  const body = <Suspense fallback={fallback}>{children}</Suspense>;
  return useInRouterContext() ? <AtAddress>{body}</AtAddress> : <NotLoaded at="">{body}</NotLoaded>;
};
