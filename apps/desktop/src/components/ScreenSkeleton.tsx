import { Skeleton } from "../ui";

// The shape of a surface while its chunk or its data is on the way: never a
// blank frame, never a spinner — the layout a person is about to see, in the
// paper it will arrive in.
export function ScreenSkeleton({ kind }: { kind?: string }) {
  if (kind === "library") {
    return (
      <div className="ss ss-library" data-testid="screen-skeleton" aria-hidden="true">
        <div className="ss-head">
          <Skeleton w={96} h={11} />
          <Skeleton w={240} h={32} />
          <Skeleton w={360} h={13} />
        </div>
        <div className="ss-grid">
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className="ss-card">
              <Skeleton w="100%" h={168} r="md" />
              <Skeleton w="72%" h={13} />
              <Skeleton w="44%" h={11} />
            </div>
          ))}
        </div>
      </div>
    );
  }
  if (kind === "lexicon" || kind === "voice") {
    return (
      <div className={`ss ss-${kind}`} data-testid="screen-skeleton" aria-hidden="true">
        <div className="ss-head">
          <Skeleton w={110} h={11} />
          <Skeleton w={220} h={32} />
          <Skeleton w={420} h={13} />
        </div>
        <div className="ss-rows">
          {Array.from({ length: 5 }, (_, i) => (
            <div key={i} className="ss-row">
              <Skeleton w={i % 2 ? "58%" : "72%"} h={16} />
              <Skeleton w={96} h={11} />
            </div>
          ))}
        </div>
      </div>
    );
  }
  if (kind === "explore") {
    return (
      <div className="ss ss-explore" data-testid="screen-skeleton" aria-hidden="true">
        <div className="ss-field" />
        <div className="ss-head ss-float">
          <Skeleton w={96} h={11} />
          <Skeleton w={180} h={22} />
          <Skeleton w={260} h={12} />
        </div>
      </div>
    );
  }
  if (kind === "board") {
    return (
      <div className="ss ss-board" data-testid="screen-skeleton" aria-hidden="true">
        <div className="ss-field" />
        <div className="ss-cards">
          <Skeleton w={200} h={92} r="md" />
          <Skeleton w={200} h={92} r="md" />
          <Skeleton w={200} h={92} r="md" />
        </div>
      </div>
    );
  }
  if (kind === "home") {
    return (
      <div className="ss ss-home" data-testid="screen-skeleton" aria-hidden="true">
        <div className="ss-head">
          <Skeleton w={130} h={11} />
          <Skeleton w={320} h={34} />
        </div>
        <div className="ss-grid ss-home-grid">
          <div className="ss-card">
            <Skeleton w="100%" h={148} r="md" />
            <Skeleton w="62%" h={14} />
          </div>
          <div className="ss-card">
            <Skeleton w="100%" h={148} r="md" />
            <Skeleton w="48%" h={14} />
          </div>
        </div>
      </div>
    );
  }
  // note, concept, source, history — a page of prose in the header rhythm
  return (
    <div className="ss ss-page" data-testid="screen-skeleton" aria-hidden="true">
      <div className="ss-head">
        <Skeleton w={140} h={11} />
        <Skeleton w="46%" h={34} />
        <Skeleton w={280} h={13} />
      </div>
      <div className="ss-prose">
        {["92%", "88%", "76%", "94%", "62%"].map((w, i) => (
          <Skeleton key={i} w={w} h={14} />
        ))}
      </div>
    </div>
  );
}
