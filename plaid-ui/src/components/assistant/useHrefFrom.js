import { useAssistantScope } from './subject.js';

/**
 * How a change's link is written on the screen the panel stands beside: the
 * adapter's `hrefFrom` where it has one, else as it is.
 */
export const useHrefFrom = (adapter) => {
  const subject = useAssistantScope();
  return (href) => (href && adapter.hrefFrom ? adapter.hrefFrom(href, subject) : href);
};
