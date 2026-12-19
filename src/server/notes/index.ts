
/**
 * Milestone 2.1 storage engine (the public API; the parts live in the files next to this one).
 *
 *   <baseFolder>/<Folder>/<SubFolder>/NT-1001_My title.note/NT-1001.md
 *                                                          /media/
 *   <baseFolder>/_Trash/...            (soft-deleted notes and folders)
 *   <baseFolder>/.cloudnotes.json      (ID prefix + counter)
 *
 * Everything is read and written through the Storage contract (storage/types.ts); the WebDAV adapter keeps every path inside
 * WebDAV Url + Notes Base Folder.
 */

export { TRASH, ID_RE, noteFile, ensureBase } from './common';
export type { FolderNode, NoteSummary, TitleAlign, NoteFull, NotePatch } from './common';
export { folderSegs, validateFolderName } from './names';
export { parseNote, serializeNote } from './frontmatter';
export { loadConfig, setIdPrefix, loadBookmarksConfig, setBookmarkIdPrefix, allocateBookmarkId } from './ids';
export { listFolders, createFolder, renameFolder, moveFolder, deleteFolder } from './folders';
export { listNotes, createNote, measureNote, getNote, updateNote, moveNote, trashNote } from './notes';
export { putMedia, deleteMedia, getMedia, listMedia } from './media';
export type { MediaPart } from './media';
export { indexFolders, readLinks, readNotesForIndex, indexNoteLinks } from './links';
export type { IndexNote, IndexedNote } from './links';
export { trashSegs, listTrash, restoreTrashedNote, restoreTrashedFolder, deleteTrashed, emptyTrash, purgeTrash } from './trash';
export type { TrashFolder } from './trash';
