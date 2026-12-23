"use client";

import { useState, type ComponentProps } from "react";
import { copy } from "@/lib/i18n";
import { useStore } from "@/lib/store";

export default function PasswordInput({
  className,
  confirmation = false,
  ...props
}: Omit<ComponentProps<"input">, "type"> & { confirmation?: boolean }) {
  const [visible, setVisible] = useState(false);
  const { language } = useStore();
  const t = copy[language].auth;
  const action = visible ? t.hidePassword : t.showPassword;
  return (
    <div className="relative">
      <input
        {...props}
        type={visible ? "text" : "password"}
        spellCheck={false}
        autoCapitalize="none"
        className={`${className} pr-12`}
      />
      <button
        type="button"
        aria-controls={props.id}
        aria-label={confirmation ? `${action} — ${t.confirmPassword}` : action}
        onClick={() => setVisible(!visible)}
        className="absolute inset-y-0 right-0 my-auto grid size-11 place-items-center rounded-sm text-pine hover:bg-mint focus-visible:outline-offset-[-4px]"
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          aria-hidden="true"
          stroke="currentColor"
          fill="none"
          strokeWidth="1.7"
          strokeLinecap="round"
        >
          <path d="M2 12Q12 -3 22 12Q12 27 2 12Z" />
          <circle cx="12" cy="12" r="3" />
          {visible && <path d="M3 3L21 21" />}
        </svg>
      </button>
    </div>
  );
}
