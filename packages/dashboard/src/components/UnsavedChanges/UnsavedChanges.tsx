import { createContext, useCallback, useContext, useEffect, useRef, type ReactNode } from 'react';
import { useRouter } from 'next/router';

const message = 'You have unsaved changes. Leave this page and discard them?';
const UnsavedChangesContext = createContext<{ register: (id: symbol, dirty: boolean) => void; confirmNavigation: () => boolean }>({ register: () => {}, confirmNavigation: () => true });

export function UnsavedChangesProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const dirtyForms = useRef(new Set<symbol>());
  const register = useCallback((id: symbol, dirty: boolean) => {
    if (dirty) dirtyForms.current.add(id);
    else dirtyForms.current.delete(id);
  }, []);
  const confirmNavigation = useCallback(() => !dirtyForms.current.size || window.confirm(message), []);

  useEffect(() => {
    function beforeUnload(event: BeforeUnloadEvent) {
      if (!dirtyForms.current.size) return;
      event.preventDefault();
      event.returnValue = '';
    }
    function followLink(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest('a') : null;
      if (!link || link.hasAttribute('download') || (link.target && link.target !== '_self')) return;
      const url = new URL(link.href, window.location.href);
      // External navigation uses the browser's beforeunload warning; in-page anchors preserve the form.
      if (url.origin !== window.location.origin || (url.pathname === window.location.pathname && url.search === window.location.search)) return;
      if (!confirmNavigation()) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
    router.beforePopState(() => {
      if (!dirtyForms.current.size) return true;
      if (confirmNavigation()) return true;
      // A browser history move already changed the address; restore the current page.
      void router.replace(router.asPath, undefined, { shallow: true, scroll: false });
      return false;
    });
    document.addEventListener('click', followLink, true);
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      document.removeEventListener('click', followLink, true);
      router.beforePopState(() => true);
      window.removeEventListener('beforeunload', beforeUnload);
    };
  }, [router, confirmNavigation]);

  return <UnsavedChangesContext.Provider value={{ register, confirmNavigation }}>{children}</UnsavedChangesContext.Provider>;
}

export function useUnsavedChanges(dirty: boolean) {
  const { register } = useContext(UnsavedChangesContext);
  const id = useRef(Symbol('form'));
  useEffect(() => {
    const formId = id.current;
    register(formId, dirty);
    return () => register(formId, false);
  }, [dirty, register]);
  return () => !dirty || window.confirm('Discard unsaved changes to this form?');
}

export function useConfirmNavigation() {
  return useContext(UnsavedChangesContext).confirmNavigation;
}
