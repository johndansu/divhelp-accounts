import { X } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useLocation } from 'react-router';
import { Button } from './Button.js';

export type Tone = 'success' | 'error' | 'warning' | 'info';

interface Message {
  readonly id: number;
  readonly text: string;
  readonly tone: Tone;
  /** Moves with the action that made it: it survives the next change of screen. */
  follows: boolean;
}

interface Messages {
  /** Shows one message. It replaces any other and stays until closed (docs/05 §6). */
  readonly notify: (text: string, options?: { tone?: Tone; follow?: boolean }) => void;
  readonly clear: () => void;
}

const MessagesContext = createContext<Messages | null>(null);
const CurrentContext = createContext<Message | null>(null);

export function MessagesProvider({ children }: { children: ReactNode }) {
  const [current, setCurrent] = useState<Message | null>(null);
  const next = useRef(1);
  const notify = useCallback<Messages['notify']>((text, options = {}) => {
    setCurrent({
      id: next.current++,
      text,
      tone: options.tone ?? 'success',
      follows: options.follow ?? false,
    });
  }, []);
  const clear = useCallback(() => setCurrent(null), []);
  const api = useMemo(() => ({ notify, clear }), [notify, clear]);
  return (
    <MessagesContext value={api}>
      <CurrentContext value={current}>{children}</CurrentContext>
    </MessagesContext>
  );
}

export function useMessages(): Messages {
  const api = useContext(MessagesContext);
  if (api === null) throw new Error('useMessages needs a MessagesProvider.');
  return api;
}

/**
 * Where messages appear: in the page, under the top bar, so they never cover what has
 * focus. A message goes when it is closed, replaced, or the person moves to another screen.
 */
export function MessageArea() {
  const current = useContext(CurrentContext);
  const { clear } = useMessages();
  const { pathname } = useLocation();
  const shownOn = useRef<string | null>(null);

  useEffect(() => {
    if (current === null) {
      shownOn.current = null;
      return;
    }
    if (shownOn.current === null) {
      shownOn.current = pathname;
      return;
    }
    if (shownOn.current !== pathname) {
      if (current.follows) {
        current.follows = false;
        shownOn.current = pathname;
      } else clear();
    }
  }, [current, pathname, clear]);

  return (
    <div className="messages" role="status" aria-live="polite">
      {current && (
        <Toast key={current.id} tone={current.tone} text={current.text} onClose={clear} />
      )}
    </div>
  );
}

export function Toast({ tone, text, onClose }: { tone: Tone; text: string; onClose?: () => void }) {
  return (
    <div className={`toast toast--${tone}`}>
      <span className="toast__text">{text}</span>
      {onClose && (
        <Button variant="quiet" icon={X} onClick={onClose}>
          Close
        </Button>
      )}
    </div>
  );
}
