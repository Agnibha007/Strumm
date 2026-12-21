export default function PlaylistDetailLoading() {
  return (
    <div className="space-y-8 soft-enter" role="status" aria-busy="true" aria-label="Loading playlist">
      <div className="reform-panel p-6 sm:p-8 flex flex-col md:flex-row gap-6 animate-pulse">
        <div className="w-44 h-44 bg-border/40 border border-border flex-shrink-0" />
        <div className="flex-1 space-y-4">
          <div className="h-5 w-24 bg-border/40" />
          <div className="h-10 w-2/3 bg-border/50" />
          <div className="h-4 w-1/2 bg-border/30" />
          <div className="flex gap-3 pt-2">
            <div className="h-10 w-28 bg-border/50" />
            <div className="h-10 w-28 bg-border/40" />
          </div>
        </div>
      </div>

      <div className="border border-border divide-y divide-border animate-pulse">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="flex items-center gap-4 px-4 py-3">
            <div className="w-6 h-4 bg-border/30" />
            <div className="w-10 h-10 bg-border/40 flex-shrink-0" />
            <div className="flex-1 space-y-2">
              <div className="h-4 w-1/3 bg-border/40" />
              <div className="h-3 w-1/4 bg-border/30" />
            </div>
            <div className="w-10 h-4 bg-border/30" />
          </div>
        ))}
      </div>
    </div>
  );
}
