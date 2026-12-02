// Drop-zone wrappers for Stage 2 drag-and-drop (dnd-kit).
// Ids follow the contract: `drop-track:<trackId>` and
// `drop-new-track:<jobId>`. The App's onDragEnd reads `over.data.current`
// ({type:'track'|'new-track', ...}) to decide what to create.
import type { ReactNode } from 'react';
import { useDroppable } from '@dnd-kit/core';
import './TrackDropZone.css';

interface TrackDropZoneProps {
  trackId: string;
  jobId: string;
  children: ReactNode;
}

export function TrackDropZone({ trackId, jobId, children }: TrackDropZoneProps) {
  const { isOver, setNodeRef } = useDroppable({
    id: `drop-track:${trackId}`,
    data: { type: 'track', trackId, jobId },
  });
  return (
    <div ref={setNodeRef} className={`track-drop-zone${isOver ? ' over' : ''}`}>
      {children}
    </div>
  );
}

interface NewTrackDropZoneProps {
  jobId: string;
  children: ReactNode;
}

export function NewTrackDropZone({ jobId, children }: NewTrackDropZoneProps) {
  const { isOver, setNodeRef } = useDroppable({
    id: `drop-new-track:${jobId}`,
    data: { type: 'new-track', jobId },
  });
  return (
    <div ref={setNodeRef} className={`new-track-drop-zone${isOver ? ' over' : ''}`}>
      {children}
    </div>
  );
}
