import { useId, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { LoaderCircle } from 'lucide-react';
import type { Board, BoardMember, Role } from '@tact/shared';
import { api } from '../lib/api';
import { boardQueryKey } from '../board/keys';
import { Modal, Toast } from './Controls';
import { Avatar } from '../card/Badges';
import s from './WorkspaceDialogs.module.css';

type Change = { email: string } | { member: BoardMember; role?: Role };
type Props = {
  board: Board;
  userId: string;
  close: () => void;
  leave: () => void;
};

export function Share({ board, userId, close, leave }: Props) {
  const inviteId = useId();
  const cache = useQueryClient();
  const path = '/boards/' + board.id + '/members';
  const key = ['members', board.id];
  const [email, setEmail] = useState('');
  const [confirmation, setConfirmation] = useState<{
    member: BoardMember;
    role?: Role;
  }>();
  const members = useQuery({
    queryKey: key,
    queryFn: () => api<BoardMember[]>(path),
    gcTime: 0,
  });
  const people = members.data ?? [];
  const owner = people.some((m) => m.id === userId && m.role === 'owner');
  const onlyOwner = people.filter((m) => m.role === 'owner').length === 1;
  const change = useMutation({
    mutationFn: async (action: Change) => {
      if ('email' in action) await api(path, 'POST', { email: action.email });
      else if (action.role)
        await api(path + '/' + action.member.id, 'PATCH', {
          role: action.role,
        });
      else await api(path + '/' + action.member.id, 'DELETE');
    },
    onSuccess: async (_, action) => {
      setEmail('');
      setConfirmation(undefined);
      const leaving =
        'member' in action && action.member.id === userId && !action.role;
      if (leaving) {
        cache.setQueryData<Board[]>(['boards'], (boards) =>
          boards?.filter((item) => item.id !== board.id),
        );
        leave();
        cache.removeQueries({ queryKey: boardQueryKey(board.id) });
        cache.removeQueries({ queryKey: ['card'], type: 'inactive' });
      }
      await Promise.all([
        cache.invalidateQueries({ queryKey: ['boards'] }),
        !leaving && cache.invalidateQueries({ queryKey: key }),
        !leaving &&
          cache.invalidateQueries({ queryKey: boardQueryKey(board.id) }),
        cache.invalidateQueries({ queryKey: ['card'] }),
      ]);
    },
    onError: () => {
      setConfirmation(undefined);
      void members.refetch();
    },
  });
  const pending = change.isPending;
  const subject = confirmation?.member;
  const question = confirmation?.role
    ? confirmation.role === 'owner'
      ? 'Make an owner?'
      : 'Change to member?'
    : subject?.id === userId
      ? 'Leave board?'
      : 'Remove member?';
  return (
    <Modal
      name={owner ? 'Share board' : 'Board members'}
      close={() => {
        if (!pending) close();
      }}
    >
      {confirmation ? (
        <div>
          <h2>{question}</h2>
          <p className="archive-title">{confirmation.member.email}</p>
          <div className="actions">
            <button
              type="button"
              className="subtle"
              autoFocus
              disabled={pending}
              onClick={() => setConfirmation(undefined)}
            >
              Cancel
            </button>
            <button
              type="button"
              className={confirmation.role ? 'primary' : 'danger'}
              disabled={pending}
              onClick={() => change.mutate(confirmation)}
            >
              {confirmation.role
                ? 'Change role'
                : subject?.id === userId
                  ? 'Leave'
                  : 'Remove'}
            </button>
          </div>
        </div>
      ) : (
        <>
          <h2>{owner ? 'Share board' : 'Board members'}</h2>
          {owner && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!pending && email.trim()) change.mutate({ email });
              }}
            >
              <label htmlFor={inviteId} className="field-label">
                Invite by email
              </label>
              <div className={s.invite}>
                <input
                  id={inviteId}
                  type="email"
                  placeholder="Email address"
                  aria-label="Email address"
                  aria-invalid={!!change.error || undefined}
                  maxLength={254}
                  required
                  autoFocus
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
                <button className="primary" disabled={!email.trim() || pending}>
                  Add
                </button>
              </div>
            </form>
          )}
          {members.isPending && (
            <LoaderCircle
              className="spinner"
              role="status"
              aria-label="Loading members"
            />
          )}
          <div className={s.people}>
            {people.map((member) => {
              const self = member.id === userId;
              const locked = member.role === 'owner' && onlyOwner;
              return (
                <div className={s.person} key={member.id}>
                  <Avatar email={member.email} decorative />
                  <span>{member.email}</span>
                  {!locked && (owner || self) ? (
                    <select
                      aria-label={'Access for ' + member.email}
                      disabled={pending}
                      value={member.role}
                      onChange={(e) => {
                        const next = e.target.value;
                        if (next === 'remove') setConfirmation({ member });
                        else if (next === 'owner' || next === 'member')
                          setConfirmation({ member, role: next });
                      }}
                    >
                      {owner && <option value="owner">Owner</option>}
                      <option value="member">Member</option>
                      <option value="remove">
                        {self ? 'Leave' : 'Remove'}
                      </option>
                    </select>
                  ) : (
                    <small>
                      {member.role === 'owner' ? 'Owner' : 'Member'}
                    </small>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
      {members.error ? (
        <Toast message={members.error.message} close={close} />
      ) : (
        change.error && (
          <Toast message={change.error.message} close={change.reset} />
        )
      )}
    </Modal>
  );
}
