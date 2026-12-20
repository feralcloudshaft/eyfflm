"use client";

/** Hide-zero checkbox with an always-visible hidden count and one-tap unhide. */
export function HideZeroToggle({
  hideZero,
  hiddenCount,
  onChange,
}: {
  hideZero: boolean;
  hiddenCount: number;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-dim dark:text-dim-dark">
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={hideZero}
          onChange={(e) => onChange(e.target.checked)}
          className="accent-blush-500"
        />
        Hide zero balances
      </label>
      {hideZero && (
        <span role="status">
          {hiddenCount} hidden
          {hiddenCount > 0 && (
            <>
              {" · "}
              <button
                type="button"
                onClick={() => onChange(false)}
                className="font-medium text-blush-500 hover:text-blush-600"
              >
                Show all
              </button>
            </>
          )}
        </span>
      )}
    </div>
  );
}

/**
 * Pin/unpin control for one asset row. The accessible name includes the
 * issuer so same-code assets from different issuers are distinguishable to
 * screen readers (pins match the full CODE:ISSUER).
 */
export function PinToggle({
  code,
  issuer,
  pinned,
  onToggle,
}: {
  code: string;
  /** Omit for native XLM. */
  issuer?: string;
  pinned: boolean;
  onToggle: () => void;
}) {
  const label = issuer ? `${code} issued by ${issuer}` : code;
  return (
    <button
      type="button"
      aria-pressed={pinned}
      aria-label={`${pinned ? "Unpin" : "Pin"} ${label}`}
      onClick={onToggle}
      className="inline-flex min-h-[var(--nyx-control-min-height)] items-center text-xs font-medium text-blush-500 hover:text-blush-600"
    >
      {pinned ? "Pinned" : "Pin"}
    </button>
  );
}
