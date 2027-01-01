import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import type { TrelloImportResult } from '@tact/shared';
import { api } from '../lib/api';
import { Modal } from './Controls';

export function TrelloImport({ close, archive }: { close: () => void; archive: () => void }) {
  const cache = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<TrelloImportResult>();

  async function upload(file: File) {
    setError('');
    if (file.size > 8 * 1024 * 1024) return setError('Choose a JSON file up to 8 MiB.');
    setBusy(true);
    try {
      const data: unknown = JSON.parse(await file.text());
      const imported = await api<TrelloImportResult>('/imports/trello', 'POST', data);
      await cache.invalidateQueries({ queryKey: ['boards'] });
      setResult(imported);
    } catch (err) {
      setError(err instanceof SyntaxError ? 'Choose a valid Trello board JSON file.' :
        err instanceof Error ? err.message : 'Import failed. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal name="Import from Trello" close={() => { if (!busy) close(); }}>
      <h2>Import from Trello</h2>
      {result ? (
        <>
          <p role="status">
            {result.created ? 'Board imported.' : 'Already imported. Your Tact changes are intact.'}
            {result.archived && ' This board is archived.'}
          </p>
          {result.warnings && result.warnings.length > 0 && (
            <ul aria-label="Import notices">
              {result.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          )}
          <button className="primary" type="button" onClick={() => {
            if (result.archived) return archive();
            close();
            navigate('/boards/' + result.id);
          }}>{result.archived ? 'View archived boards' : 'Open board'}</button>
        </>
      ) : (
        <>
          <p>Choose a Trello board JSON export up to 8 MiB. Repeat imports keep the existing board unchanged.</p>
          <p>Archives, descriptions, checklists, comments and URL links are preserved. Members, uploaded files, custom fields and activity history are skipped.</p>
          <input type="file" aria-label="Trello board JSON" accept=".json,application/json"
            disabled={busy} onChange={event => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void upload(file);
            }} />
          {busy && <p role="status">Importing board…</p>}
          {error && <p role="alert">{error}</p>}
        </>
      )}
    </Modal>
  );
}
