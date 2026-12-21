import React from 'react';

export function Svg({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}
export const FolderIcon = () => (
  <Svg className="folder-ico">
    <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
  </Svg>
);
export const ChevronIcon = () => (
  <Svg>
    <path d="m9 18 6-6-6-6" />
  </Svg>
);
export const ChevronLeftIcon = () => (
  <Svg>
    <path d="m15 18-6-6 6-6" />
  </Svg>
);
export const RefreshIcon = () => (
  <Svg>
    <path d="M4 12v-3a3 3 0 0 1 3-3h13m-3-3 3 3-3 3" />
    <path d="M20 12v3a3 3 0 0 1-3 3H4m3 3-3-3 3-3" />
  </Svg>
);
export const TrashIcon = ({ className = 'folder-ico' }: { className?: string }) => (
  <Svg className={className}>
    <path d="M3 6h18" />
    <path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
    <path d="m19 6-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
    <path d="M10 11v6M14 11v6" />
  </Svg>
);
export const NoteIcon = ({ className = 'folder-ico' }: { className?: string }) => (
  <Svg className={className}>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
    <path d="M14 3v5h5M9 13h6M9 17h6" />
  </Svg>
);
export const EyeIcon = ({ className = 'mode-ico' }: { className?: string }) => (
  <Svg className={className}>
    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
    <circle cx="12" cy="12" r="3" />
  </Svg>
);
export const TextSizeIcon = ({ className = 'mode-ico' }: { className?: string }) => (
  <Svg className={className}>
    <path d="M3 7V5h13v2" />
    <path d="M10 5v14" />
    <path d="M8 19h4" />
    <path d="M15 13v-1h6v1" />
    <path d="M18 12v7" />
    <path d="M17 19h2" />
  </Svg>
);
export const PencilIcon = ({ className = 'mode-ico' }: { className?: string }) => (
  <Svg className={className}>
    <path d="M17 3a2.85 2.85 0 0 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
    <path d="m15 5 4 4" />
  </Svg>
);

export const PowerIcon = () => (
  <Svg className="power-ico">
    <path d="M12 2v10" />
    <path d="M18.4 6.6a9 9 0 1 1-12.8 0" />
  </Svg>
);

export const AppLockIcon = () => (
  <Svg className="applock-ico">
    <rect x="5" y="11" width="14" height="9" rx="2" />
    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
  </Svg>
);

export const BookmarkIcon = ({ className = 'bookmark-ico' }: { className?: string }) => (
  <Svg className={className}>
    <path d="M19 21 12 16l-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2Z" />
  </Svg>
);

export const CheckIcon = () => (
  <Svg>
    <path d="M5 13 9 17 19 7" />
  </Svg>
);

export const LinkIcon = ({ className = 'bookmark-ico' }: { className?: string }) => (
  <Svg className={className}>
    <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
    <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
  </Svg>
);

export const GlobeIcon = ({ className = 'bookmark-ico' }: { className?: string }) => (
  <Svg className={className}>
    <circle cx="12" cy="12" r="9" />
    <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
  </Svg>
);

/** A note with a bookmark ribbon: "a bookmark in another note". */
export const NoteBookmarkIcon = ({ className = 'bookmark-ico' }: { className?: string }) => (
  <Svg className={className}>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
    <path d="M14 3v5h5" />
    <path d="M14.5 17.5 12 15.6l-2.5 1.9V11h5Z" />
  </Svg>
);

/** Fold every section (lucide "chevrons-down-up"). */
export const CollapseAllIcon = () => (
  <Svg>
    <path d="m7 20 5-5 5 5" />
    <path d="m7 4 5 5 5-5" />
  </Svg>
);
/** Unfold every section (lucide "chevrons-up-down"). */
export const ExpandAllIcon = () => (
  <Svg>
    <path d="m7 15 5 5 5-5" />
    <path d="m7 9 5-5 5 5" />
  </Svg>
);

/** Undo / redo: a curved arrow that turns back (lucide "undo-2" / "redo-2"). */
export const UndoIcon = () => (
  <Svg>
    <path d="M9 14 4 9l5-5" />
    <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
  </Svg>
);
export const RedoIcon = () => (
  <Svg>
    <path d="m15 14 5-5-5-5" />
    <path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" />
  </Svg>
);

/** Large outline pictures for the empty states of the note list. */
export const EmptyNotesIcon = ({ className }: { className?: string }) => (
  <Svg className={className}>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
    <path d="M14 3v5h5" />
    <path d="M9 13h6M9 17h4" />
  </Svg>
);
export const EmptyStarIcon = ({ className }: { className?: string }) => (
  <Svg className={className}>
    <path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9Z" />
  </Svg>
);
export const EmptyClockIcon = ({ className }: { className?: string }) => (
  <Svg className={className}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </Svg>
);
export const EmptySearchIcon = ({ className }: { className?: string }) => (
  <Svg className={className}>
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </Svg>
);

/** Voice typing: sound bars turning into a text cursor. */
export const VoiceTypeIcon = () => (
  <Svg className="tb-ico">
    <path d="M3.5 9.5v5M7 6.5v11M10.5 9.5v5" />
    <path d="M17 4v16M14.5 4h5M14.5 20h5" />
  </Svg>
);

/** Tidy up / Summarize: a small sparkle (line icon). */
export const AiIcon = () => (
  <Svg className="tb-ico">
    <path d="M10 3.5l1.7 4.8 4.8 1.7-4.8 1.7L10 16.5l-1.7-4.8L3.5 10l4.8-1.7z" />
    <path d="M18 3v4M16 5h4M18 15v5M15.5 17.5h5" />
  </Svg>
);

/** The sort button shows what the list is sorted by: a page with a bold title bar = Title, clock = Last updated, calendar = Created, stack = Size; the arrow is the direction. */
export const SortTitleIcon = ({ className = 'sort-ico' }: { className?: string }) => (
  <Svg className={className}>
    <rect x="4.5" y="1.5" width="15" height="21" rx="3" />
    <path d="M8 7.5h8" strokeWidth="3.4" />
  </Svg>
);
export const SortUpdatedIcon = ({ className = 'sort-ico' }: { className?: string }) => (
  <Svg className={className}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 3" />
  </Svg>
);
export const SortCreatedIcon = ({ className = 'sort-ico' }: { className?: string }) => (
  <Svg className={className}>
    <path d="M12.5 21H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v5" />
    <path d="M16 3v4" />
    <path d="M8 3v4" />
    <path d="M4 11h16" />
    <path d="M16 19h6" />
    <path d="M19 16v6" />
  </Svg>
);
export const SortSizeIcon = ({ className = 'sort-ico' }: { className?: string }) => (
  <Svg className={className}>
    <ellipse cx="12" cy="6" rx="8" ry="3" />
    <path d="M4 6v6a8 3 0 0 0 16 0V6" />
    <path d="M4 12v6a8 3 0 0 0 16 0v-6" />
  </Svg>
);
export const SortArrowIcon = ({ up }: { up: boolean }) => (
  <Svg className="sort-arrow">
    {up ? (
      <>
        <path d="M12 19V5" />
        <path d="m6 11 6-6 6 6" />
      </>
    ) : (
      <>
        <path d="M12 5v14" />
        <path d="m18 13-6 6-6-6" />
      </>
    )}
  </Svg>
);
