// Second-project panel — Stage 2. Implements SecondProjectPanelProps from
// src/shared/stage2.ts.
//
// Compact panel for opening a second project side by side with the main
// one: a job picker plus that job's tracks as simple read-only rows.
// Each row is wrapped in a TrackDropZone so library items can be dropped
// onto the second project's tracks. Selecting a row calls onSelectTrack.
//
// NOTE: the App passes `jobs` already excluding the main selected job (this
// component has no main-job prop); `tracks` are the open job's tracks.
import { TrackDropZone, NewTrackDropZone } from '../dnd/TrackDropZone';
import type { SecondProjectPanelProps } from '../shared/stage2';
import './SecondProjectPanel.css';

export function SecondProjectPanel(props: SecondProjectPanelProps) {
  const {
    jobs,
    tracks,
    openJobId,
    onOpenJob,
    selectedTrackId,
    onSelectTrack,
    playhead,
    zoom,
  } = props;

  const openJob = jobs.find((j) => j.job_id === openJobId) ?? null;

  return (
    <section className="second-project-panel" aria-label="Second project">
      <div className="second-project-head">
        <h3>Second project</h3>
        <select
          value={openJobId ?? ''}
          onChange={(e) => onOpenJob(e.target.value || null)}
          aria-label="Open a second project"
        >
          <option value="">— pick a song —</option>
          {jobs.map((job) => (
            <option key={job.job_id} value={job.job_id}>
              {job.filename}
              {job.status !== 'done' ? ` (${job.status})` : ''}
            </option>
          ))}
        </select>
        {openJob && (
          <span className="muted small second-project-meta">
            {openJob.key ? `key ${openJob.key} · ` : ''}
            {openJob.bpm ? `${openJob.bpm} BPM · ` : ''}
            ▶ {playhead.toFixed(1)}s · zoom {zoom.toFixed(1)}×
          </span>
        )}
      </div>

      {!openJob && (
        <p className="muted small">
          Pick a song to open it next to the main project. Drag library items
          onto its tracks, or drop one below to add it as a new track.
        </p>
      )}

      {openJob && tracks.length === 0 && (
        <p className="muted small">
          {openJob.filename} has no tracks yet
          {openJob.status !== 'done' ? ` — split is ${openJob.status}` : ''}.
        </p>
      )}

      {openJob && tracks.length > 0 && (
        <ul className="second-project-tracks">
          {tracks.map((track) => (
            <li key={track.id}>
              <TrackDropZone trackId={track.id} jobId={openJob.job_id}>
                <button
                  type="button"
                  className={`second-project-track${track.id === selectedTrackId ? ' selected' : ''}`}
                  onClick={() => onSelectTrack(track.id)}
                  title={`${track.stemName} — click to select`}
                >
                  <span className="second-project-track-name">
                    {track.stemName}
                  </span>
                  <span className="muted small">{track.model}</span>
                  <span className="muted small">
                    {track.muted ? 'muted' : ''}
                    {track.solo ? ' solo' : ''}
                  </span>
                </button>
              </TrackDropZone>
            </li>
          ))}
        </ul>
      )}

      {openJob && (
        <NewTrackDropZone jobId={openJob.job_id}>
          <span>Drop a library item here to add it as a new track</span>
        </NewTrackDropZone>
      )}
    </section>
  );
}
