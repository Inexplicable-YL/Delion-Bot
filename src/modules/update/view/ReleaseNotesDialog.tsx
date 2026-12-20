import { t as i18nT } from '../../../core/protocol/i18n';
import { useState } from 'react';
import { Button } from '../../../ui/Button';
import { takePendingReleaseNotes } from './notes';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '../../../ui/Dialog';

export function ReleaseNotesDialog() {
  const [notes] = useState(() =>
    window.nisyro ? takePendingReleaseNotes(window.nisyro.version) : [],
  );
  const [open, setOpen] = useState(notes.length > 0);
  if (!notes.length) return null;

  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogContent>
        <DialogTitle>
          {i18nT('update.has_been_updated_to')} {notes[0]!.version}
        </DialogTitle>
        <DialogDescription className="sr-only">
          {i18nT('update.main_changes_in_this')}
        </DialogDescription>
        <div className="mt-4 grid max-h-release-notes gap-4 overflow-y-auto">
          {notes.map((note) => (
            <section className="grid gap-1.5" key={note.version}>
              {notes.length > 1 && (
                <h3 className="text-ui-subhead text-ink-2">
                  {note.version} · {note.date}
                </h3>
              )}
              <ul className="grid list-disc gap-1.5 pl-4 text-ui-body text-ink-2">
                {note.items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </section>
          ))}
        </div>
        <div className="mt-5 flex justify-end">
          <Button autoFocus onClick={() => setOpen(false)}>
            {i18nT('update.got_it')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
