export function SkeletonBox({ className = '' }: { className?: string }) {
  return <div className={`skeleton-bar rounded-lg ${className}`} />;
}

export function KpiGridSkeleton() {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {[0, 1, 2, 3].map((i) => (
        <div
          key={i}
          className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5"
        >
          <SkeletonBox className="h-4 w-28" />
          <SkeletonBox className="mt-3 h-7 w-36" />
          <SkeletonBox className="mt-3 h-3.5 w-24" />
        </div>
      ))}
    </div>
  );
}

export function TableSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
      <div className="border-b border-[var(--border)] px-5 py-3 flex gap-4">
        <SkeletonBox className="h-4 w-20" />
        <SkeletonBox className="h-4 w-40" />
        <SkeletonBox className="h-4 w-28" />
        <SkeletonBox className="h-4 w-24 ml-auto" />
      </div>
      <div className="divide-y divide-[var(--border)]">
        {Array.from({ length: rows }).map((_, idx) => (
          <div key={idx} className="flex items-center gap-4 px-5 py-3.5">
            <SkeletonBox className="h-4 w-20" />
            <SkeletonBox className="h-4 w-44" />
            <SkeletonBox className="h-4 w-24" />
            <SkeletonBox className="h-4 w-24 ml-auto" />
          </div>
        ))}
      </div>
    </div>
  );
}
