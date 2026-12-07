// A row of buttons of which one is on. `count`, when given, shows as a small number after the label.
export function segmentedControl(
  options: { value: string; label: string; count?: number; title?: string }[],
  active: string,
  onChange: (value: string) => void,
  label?: string,
): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "pw-segmented-control";
  wrap.setAttribute("role", "group");
  if (label) wrap.setAttribute("aria-label", label);
  options.forEach(({ value, label: text, count, title }) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = text;
    btn.className = value === active ? "pw-segment pw-segment-active" : "pw-segment";
    btn.setAttribute("aria-pressed", String(value === active));
    btn.dataset.value = value;
    if (title) btn.title = title;
    if (count !== undefined) {
      const badge = document.createElement("span");
      badge.className = "pw-segment-count";
      badge.textContent = String(count);
      btn.appendChild(badge);
    }
    btn.addEventListener("click", () => {
      if (value !== active) onChange(value);
    });
    wrap.appendChild(btn);
  });
  return wrap;
}
