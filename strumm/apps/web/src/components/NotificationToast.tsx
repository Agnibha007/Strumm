"use client";

import { useNotificationStore } from "web/store/useNotificationStore";
import { CheckCircle, AlertCircle, Info, AlertTriangle, X } from "lucide-react";

export default function NotificationToast() {
  const { notifications, dismiss } = useNotificationStore();

  return (
    <div className="fixed bottom-[136px] md:bottom-24 right-4 sm:right-6 z-[100000] flex flex-col gap-2 w-full max-w-sm pointer-events-none px-4 sm:px-0">
      {notifications.map((n) => {
        let borderAccent = "border-l-4 border-l-border-strong";
        let Icon = Info;
        let iconColor = "text-text";

        if (n.type === "success") {
          borderAccent = "border-l-4 border-l-[var(--success)]";
          Icon = CheckCircle;
          iconColor = "text-[var(--success)]";
        } else if (n.type === "error") {
          borderAccent = "border-l-4 border-l-[var(--danger)]";
          Icon = AlertCircle;
          iconColor = "text-[var(--danger)]";
        } else if (n.type === "warning") {
          borderAccent = "border-l-4 border-l-primary";
          Icon = AlertTriangle;
          iconColor = "text-primary";
        }

        return (
          <div
            key={n.id}
            role="status"
            aria-live="polite"
            className={`flex items-center gap-3 px-4 py-3 bg-background text-text border border-border-strong pointer-events-auto ${borderAccent}`}
          >
            <Icon className={`w-4 h-4 flex-shrink-0 ${iconColor}`} strokeWidth={1.8} />
            <p className="text-xs font-medium flex-1 leading-snug">{n.message}</p>
            <button
              type="button"
              onClick={() => dismiss(n.id)}
              aria-label="Dismiss notification"
              className="p-1 hover:bg-surface-hover transition text-muted hover:text-text cursor-pointer"
            >
              <X className="w-3.5 h-3.5" strokeWidth={1.8} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
