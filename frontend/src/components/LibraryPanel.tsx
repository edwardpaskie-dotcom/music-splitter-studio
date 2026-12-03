// Library panel — Stage 2. Implements LibraryPanelProps from
// src/shared/stage2.ts.
//
// Folders (built-ins + custom) with inline create/rename, items grouped
// under their folder, search + sort, every item draggable via dnd-kit
// (id `lib-<item.id>`, data {type:'library-item', item}), plus the Stage 1
// upload dropzone / job list so the panel replaces the old aside content.
//
// NOTE: this component must be rendered inside a DndContext (the App owns
// it) for dragging to work.
import { useMemo, useState } from 'react';
import { useDraggable } from '@dnd-kit/core';
import type { Job } from '../api';
import type {
  LibraryFolder,
  LibraryItem,
  LibraryPanelProps,
} from '../shared/stage2';
import './LibraryPanel.css';

type SortKey = 'name' | 'newest' | 'kind';

function kindLabel(kind: LibraryItem['kind']): string {
  return kind.charAt(0).toUpperCase() + kind.slice(1);
}

function LibraryItemRow({
  item,
  folders,
  onOpenItem,
  onDeleteItem,
  onMoveItem,
}: {
  item: LibraryItem;
  folders: LibraryFolder[];
  onOpenItem: (item: LibraryItem) => void;
  onDeleteItem: (id: string) => void;
  onMoveItem: (id: string, folderId: string) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, isDragging } =
    useDraggable({
      id: `lib-${item.id}`,
      data: { type: 'library-item', item },
    });
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const style = transform
    ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` }
    : undefined;
  return (
    <li
      ref={setNodeRef}
      style={style}
      className={`lib-item${isDragging ? ' dragging' : ''}`}
      onDoubleClick={() => onOpenItem(item)}
      title={
        item.kind === 'spotify'
          ? 'Double-click to open in Spotify · reference only, no audio stored'
          : 'Double-click to open in the timeline · drag onto a track'
      }
    >
      <span className="lib-item-grip" {...listeners} {...attributes} title="Drag">
        ⋮⋮
      </span>
      <span className="lib-item-name">{item.name}</span>
      <span className="lib-item-meta muted small">
        {kindLabel(item.kind)}
        {item.bpm ? ` · ${item.bpm} BPM` : ''}
        {item.key ? ` · ${item.key}` : ''}
        {item.duration ? ` · ${Math.round(item.duration)}s` : ''}
      </span>
      <select
        className="lib-item-folder"
        value={item.folderId}
        onChange={(e) => onMoveItem(item.id, e.target.value)}
        title="Move to folder"
        aria-label={`Move ${item.name} to folder`}
      >
        {folders.map((f) => (
          <option key={f.id} value={f.id}>
            {f.name}
          </option>
        ))}
      </select>
      {confirmingDelete ? (
        <span className="lib-item-delete-confirm">
          Delete?
          <button
            type="button"
            onClick={() => onDeleteItem(item.id)}
          >
            Yes
          </button>
          <button
            type="button"
            onClick={() => setConfirmingDelete(false)}
          >
            No
          </button>
        </span>
      ) : (
        <button
          type="button"
          className="lib-item-delete"
          onClick={() => setConfirmingDelete(true)}
          title={`Delete ${item.name}`}
        >
          ✕
        </button>
      )}
    </li>
  );
}

function JobList({
  jobs,
  selectedJobId,
  selectedTrackId,
  onSelectJob,
  onSelectTrack,
}: {
  jobs: Job[];
  selectedJobId: string | null;
  selectedTrackId: string | null;
  onSelectJob: (jobId: string) => void;
  onSelectTrack: (jobId: string, trackId: string) => void;
}) {
  if (jobs.length === 0) {
    return <p className="muted">No songs yet. Upload one to split it into stems.</p>;
  }
  return (
    <>
      {jobs.map((job) => (
        <div
          key={job.job_id}
          className={`job-folder${job.job_id === selectedJobId ? ' selected' : ''}`}
          onClick={() => onSelectJob(job.job_id)}
        >
          <div className="job-title">📁 {job.filename}</div>
          <div className="job-status">
            {job.status === 'done'
              ? `Done${job.key ? ` · key ${job.key}` : ''}${job.bpm ? ` · ${job.bpm} BPM` : ''}`
              : job.status === 'failed'
                ? `Failed: ${job.error ?? 'unknown error'}`
                : `${job.stage ?? job.status} — ${job.progress}%`}
          </div>
          {job.status !== 'done' && job.status !== 'failed' && (
            <div className="progress">
              <div style={{ width: `${job.progress}%` }} />
            </div>
          )}
          {job.status === 'done' && (
            <ul className="stem-list">
              {job.stems.map((s) => {
                const trackId = `${job.job_id}:${s.name}`;
                return (
                  <li
                    key={s.name}
                    className={trackId === selectedTrackId ? 'selected' : ''}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectJob(job.job_id);
                      onSelectTrack(job.job_id, trackId);
                    }}
                  >
                    {s.name} <span className="muted small">({s.model})</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ))}
    </>
  );
}

export function LibraryPanel(props: LibraryPanelProps) {
  const {
    jobs,
    selectedJobId,
    selectedTrackId,
    items,
    folders,
    backendStatus,
    uploadError,
    uploading,
    onSelectJob,
    onSelectTrack,
    onUploadClick,
    onCreateFolder,
    onRenameFolder,
    onDeleteItem,
    onMoveItem,
    onOpenItem,
  } = props;

  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortKey>('name');
  const [newFolderName, setNewFolderName] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');

  const visibleItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? items.filter((i) => i.name.toLowerCase().includes(q))
      : [...items];
    switch (sort) {
      case 'name':
        filtered.sort((a, b) => a.name.localeCompare(b.name));
        break;
      case 'newest':
        filtered.sort((a, b) => b.createdAt - a.createdAt);
        break;
      case 'kind':
        filtered.sort(
          (a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name),
        );
        break;
    }
    return filtered;
  }, [items, query, sort]);

  const grouped = useMemo(() => {
    const byFolder = new Map<string, LibraryItem[]>();
    for (const f of folders) byFolder.set(f.id, []);
    for (const item of visibleItems) {
      const list = byFolder.get(item.folderId);
      if (list) list.push(item);
      else byFolder.get(folders[0]?.id ?? '')?.push(item);
    }
    return folders.map((f) => ({ folder: f, items: byFolder.get(f.id) ?? [] }));
  }, [visibleItems, folders]);

  const submitNewFolder = () => {
    const name = newFolderName.trim();
    if (!name) return;
    onCreateFolder(name);
    setNewFolderName('');
  };

  const submitRename = (id: string) => {
    const name = renameValue.trim();
    if (name) onRenameFolder(id, name);
    setRenamingId(null);
  };

  return (
    <div className="library-panel">
      <h2>Library</h2>

      <div className="dropzone" onClick={onUploadClick}>
        <p>
          <strong>Drop a song here</strong> or tap to choose
        </p>
        <p className="muted small">MP3, WAV, FLAC, M4A — max 100 MB</p>
      </div>
      <button className="primary big" disabled={uploading} onClick={onUploadClick}>
        {uploading ? 'Uploading…' : 'Upload a song'}
      </button>
      {uploadError && (
        <p className="error" role="alert">
          {uploadError}
        </p>
      )}
      <p className="muted small">Backend: {backendStatus}</p>

      <section className="lib-folders">
        <div className="lib-section-head">
          <h3>Folders</h3>
          <div className="lib-controls">
            <input
              type="search"
              placeholder="Search library…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search library items"
            />
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as SortKey)}
              aria-label="Sort library items"
            >
              <option value="name">Name</option>
              <option value="newest">Newest</option>
              <option value="kind">Kind</option>
            </select>
          </div>
        </div>

        {grouped.map(({ folder, items: folderItems }) => (
          <div key={folder.id} className="lib-folder">
            <div className="lib-folder-head">
              {renamingId === folder.id ? (
                <input
                  autoFocus
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                  onBlur={() => submitRename(folder.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') submitRename(folder.id);
                    if (e.key === 'Escape') setRenamingId(null);
                  }}
                  aria-label={`Rename folder ${folder.name}`}
                />
              ) : (
                <>
                  <span className="lib-folder-name">
                    📁 {folder.name}
                    <span className="muted small"> ({folderItems.length})</span>
                  </span>
                  <button
                    type="button"
                    className="lib-folder-rename"
                    onClick={() => {
                      setRenamingId(folder.id);
                      setRenameValue(folder.name);
                    }}
                    title={`Rename ${folder.name}`}
                  >
                    ✎
                  </button>
                </>
              )}
            </div>
            {folderItems.length > 0 && (
              <ul className="lib-item-list">
                {folderItems.map((item) => (
                  <LibraryItemRow
                    key={item.id}
                    item={item}
                    folders={folders}
                    onOpenItem={onOpenItem}
                    onDeleteItem={onDeleteItem}
                    onMoveItem={onMoveItem}
                  />
                ))}
              </ul>
            )}
          </div>
        ))}

        {items.length === 0 && (
          <p className="muted small">
            Nothing saved yet — split a song, save a beat or record a sound and
            it will show up here.
          </p>
        )}
        {items.length > 0 && visibleItems.length === 0 && (
          <p className="muted small">No items match “{query}”.</p>
        )}

        <div className="lib-new-folder">
          <input
            placeholder="New folder name"
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submitNewFolder();
            }}
            aria-label="New folder name"
          />
          <button type="button" onClick={submitNewFolder}>
            + Folder
          </button>
        </div>
      </section>

      <section className="lib-jobs">
        <h3>Songs</h3>
        <JobList
          jobs={jobs}
          selectedJobId={selectedJobId}
          selectedTrackId={selectedTrackId}
          onSelectJob={onSelectJob}
          onSelectTrack={onSelectTrack}
        />
      </section>

      <p className="muted small honest-note">
        Strings and wind live inside Other in Stage 1 — they are the hardest to
        separate; dedicated models come in a later stage.
      </p>
    </div>
  );
}
