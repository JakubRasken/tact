export function EmptyBoardsGraphic() {
  return (
    <svg
      viewBox="0 0 560 392"
      role="presentation"
      aria-hidden="true"
      focusable="false"
    >
      {/* soft ground shadow */}
      <ellipse
        cx="280"
        cy="360"
        rx="206"
        ry="15"
        fill="var(--text)"
        opacity="0.05"
      />

      {/* board panel */}
      <rect
        x="24"
        y="24"
        width="512"
        height="300"
        rx="22"
        fill="var(--surface-2)"
        stroke="var(--border)"
        strokeWidth="1.5"
      />

      {/* top-right accent dot on the panel edge */}
      <circle cx="512" cy="40" r="7" fill="var(--accent)" />
      <circle
        cx="512"
        cy="40"
        r="12"
        fill="none"
        stroke="var(--accent)"
        strokeWidth="1.2"
        opacity="0.35"
      />

      {/* ---- Column 1 ---- */}
      <rect
        x="42"
        y="58"
        width="148"
        height="232"
        rx="14"
        fill="var(--surface)"
        stroke="var(--border)"
        strokeWidth="1.2"
      />
      <circle cx="58" cy="76" r="3.5" fill="var(--accent)" />
      <rect
        x="70"
        y="71"
        width="58"
        height="10"
        rx="5"
        fill="var(--text)"
        opacity="0.14"
      />

      {/* ghost card */}
      <rect x="56" y="98" width="120" height="46" rx="10" fill="var(--text)" opacity="0.06" />
      <rect x="68" y="110" width="74" height="6" rx="3" fill="var(--text)" opacity="0.13" />
      <rect x="68" y="124" width="46" height="6" rx="3" fill="var(--text)" opacity="0.08" />

      <rect x="56" y="152" width="120" height="46" rx="10" fill="var(--text)" opacity="0.06" />
      <rect x="68" y="164" width="64" height="6" rx="3" fill="var(--text)" opacity="0.13" />
      <rect x="68" y="178" width="40" height="6" rx="3" fill="var(--text)" opacity="0.08" />

      {/* dashed drop slot */}
      <rect
        x="56"
        y="206"
        width="120"
        height="46"
        rx="10"
        fill="none"
        stroke="var(--accent)"
        strokeWidth="1.5"
        strokeDasharray="5 5"
        opacity="0.55"
      />
      <path
        d="M116 223v12M110 229h12"
        stroke="var(--accent)"
        strokeWidth="1.7"
        strokeLinecap="round"
        opacity="0.9"
      />

      {/* ---- Column 2 ---- */}
      <rect
        x="206"
        y="58"
        width="148"
        height="232"
        rx="14"
        fill="var(--surface)"
        stroke="var(--border)"
        strokeWidth="1.2"
      />
      <circle cx="222" cy="76" r="3.5" fill="var(--muted)" opacity="0.7" />
      <rect
        x="234"
        y="71"
        width="58"
        height="10"
        rx="5"
        fill="var(--text)"
        opacity="0.14"
      />

      <rect x="220" y="98" width="120" height="46" rx="10" fill="var(--text)" opacity="0.06" />
      <rect x="232" y="110" width="80" height="6" rx="3" fill="var(--text)" opacity="0.13" />
      <rect x="232" y="124" width="52" height="6" rx="3" fill="var(--text)" opacity="0.08" />

      <rect x="220" y="152" width="120" height="46" rx="10" fill="var(--text)" opacity="0.06" />
      <rect x="232" y="164" width="58" height="6" rx="3" fill="var(--text)" opacity="0.13" />
      <rect x="232" y="178" width="70" height="6" rx="3" fill="var(--text)" opacity="0.08" />

      <rect x="220" y="206" width="120" height="46" rx="10" fill="var(--text)" opacity="0.06" />
      <rect x="232" y="218" width="46" height="6" rx="3" fill="var(--text)" opacity="0.13" />
      <rect x="232" y="232" width="62" height="6" rx="3" fill="var(--text)" opacity="0.08" />

      {/* ---- Column 3 ---- */}
      <rect
        x="370"
        y="58"
        width="148"
        height="232"
        rx="14"
        fill="var(--surface)"
        stroke="var(--border)"
        strokeWidth="1.2"
      />
      <circle cx="386" cy="76" r="3.5" fill="var(--muted)" opacity="0.7" />
      <rect
        x="398"
        y="71"
        width="58"
        height="10"
        rx="5"
        fill="var(--text)"
        opacity="0.14"
      />

      <rect x="384" y="98" width="120" height="46" rx="10" fill="var(--text)" opacity="0.06" />
      <rect x="396" y="110" width="70" height="6" rx="3" fill="var(--text)" opacity="0.13" />
      <rect x="396" y="124" width="42" height="6" rx="3" fill="var(--text)" opacity="0.08" />

      {/* accent card */}
      <rect
        x="384"
        y="152"
        width="120"
        height="46"
        rx="10"
        fill="var(--accent-soft)"
        stroke="var(--accent)"
        strokeWidth="1.3"
      />
      <rect x="396" y="164" width="76" height="6" rx="3" fill="var(--accent)" opacity="0.5" />
      <rect x="396" y="178" width="50" height="6" rx="3" fill="var(--accent)" opacity="0.32" />
      <circle cx="488" cy="175" r="4" fill="var(--accent)" />

      <rect x="384" y="206" width="120" height="46" rx="10" fill="var(--text)" opacity="0.06" />
      <rect x="396" y="218" width="60" height="6" rx="3" fill="var(--text)" opacity="0.13" />
      <rect x="396" y="232" width="38" height="6" rx="3" fill="var(--text)" opacity="0.08" />
    </svg>
  );
}
