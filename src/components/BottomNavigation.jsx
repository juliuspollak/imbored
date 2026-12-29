import { useLayoutEffect, useRef } from "react";
import { Home, Users, MessagesSquare, TrendingUp, User } from "lucide-react";
import "./bottom-navigation.css";

const tabs = [
  [null, Home, "nav.home"],
  ["circles", Users, "account.circles"],
  ["chats", MessagesSquare, "account.chats"],
  ["progress", TrendingUp, "nav.progress"],
  ["profile", User, "nav.profile"],
];

export default function BottomNavigation({ active, onSelect, badges, t }) {
  const indicator = useRef(null);
  const previous = useRef(null);
  const index = tabs.findIndex(([id]) => id === active);

  useLayoutEffect(() => {
    const node = indicator.current;
    // Read the presentation transform before interrupting an in-flight move.
    const start = getComputedStyle(node).transform;
    node.getAnimations().forEach(animation => animation.cancel());
    const end = 'translateX(' + index * 100 + '%)';
    node.style.transform = end;
    const animate = previous.current !== null && previous.current !== index;
    previous.current = index;
    if (!animate || matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const width = node.offsetWidth;
    const from = new DOMMatrixReadOnly(start === "none" ? undefined : start).m41;
    const delta = index * width - from;
    const move = (fraction, scale) =>
      'translateX(' + (from + delta * fraction) + 'px) scaleX(' + scale + ')';
    node.animate([
      { transform: start, easing: "ease-out" },
      { transform: move(0.56, 1.12), offset: 0.34, easing: "ease-out" },
      { transform: move(1.012, 0.98), offset: 0.77, easing: "ease-in-out" },
      { transform: end },
    ], 360);
  }, [index]);

  return <div className="bottom-nav-space">
    <nav className="bottom-nav" aria-label={t("nav.primary")}>
      <div className="bottom-nav-track">
        <span ref={indicator} className="bottom-nav-indicator" aria-hidden="true" />
        {tabs.map(([id, Icon, label]) => <button key={label} type="button"
          aria-current={active === id ? "page" : undefined} onClick={() => onSelect(id)}>
          <span className="bottom-nav-icon"><Icon size={19} aria-hidden="true" />
            {!!badges[id] && <span className="bottom-nav-count">{badges[id] > 99 ? "99+" : badges[id]}</span>}
          </span>
          {t(label)}
        </button>)}
      </div>
    </nav>
  </div>;
}
