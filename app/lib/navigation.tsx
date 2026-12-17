import { createContext, useContext } from "react";
import type { AnchorHTMLAttributes, MouseEvent } from "react";

type Navigate = (path: string) => void;

const NavigateContext = createContext<Navigate>(() => {});

export const NavigateProvider = NavigateContext.Provider;

export function useNavigate(): Navigate {
  return useContext(NavigateContext);
}

// A real anchor, so it is focusable, announced as a link, and opens in a new tab on
// Ctrl/Cmd/middle-click; only a plain click is handled client-side.
export function Link(
  { href, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string },
) {
  const navigate = useNavigate();
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (
      event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey ||
      event.shiftKey || event.altKey
    ) return;
    event.preventDefault();
    navigate(href);
  };
  return <a href={href} onClick={handleClick} {...rest} />;
}
