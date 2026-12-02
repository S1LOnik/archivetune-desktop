export default function RetryNotice({ message, onRetry, busy = false, label = 'Try Again' }: {
  message: string;
  onRetry: () => void;
  busy?: boolean;
  label?: string;
}) {
  return (
    <div className="flex flex-col items-center gap-3 py-12 text-center text-on-surface-variant">
      <p role="alert" className="text-sm">{message}</p>
      <button
        onClick={onRetry}
        disabled={busy}
        className="px-4 py-2 rounded-xl bg-primary text-on-primary text-sm disabled:opacity-50"
      >
        {label}
      </button>
    </div>
  );
}
