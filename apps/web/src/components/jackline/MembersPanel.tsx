import { useMemo, useState } from "react";
import { useAuth } from "@/components/auth-provider";
import { Field, FieldSelect } from "@/components/jackline/FormBits";
import { DataList, DataListEmpty, DataListRow, ResponsiveTable } from "@/components/jackline/DataList";
import { ResponsiveDialog } from "@/components/jackline/ResponsiveDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ApiError } from "@/lib/api";
import { jacklineApi, type RemovedMemberResult } from "@/lib/jackline-api";
import {
  memberActionState,
  removalSummary,
  roleChoicesFor,
  roleNeedsTeam,
  type MemberActor,
  type MemberRow,
} from "@/lib/memberActions";
import { roleLabel, type PermissionGrants } from "@/lib/permissions";

type Dialogs =
  | { kind: "role"; member: MemberRow }
  | { kind: "remove"; member: MemberRow }
  | null;

/** Shows the API's own message (it explains 400s such as "last owner"). */
function errorMessage(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback;
}

export function MembersPanel({
  members,
  onChanged,
  onNotice,
}: {
  members: MemberRow[];
  /** Reload the list after a successful change. */
  onChanged: () => Promise<void>;
  onNotice: (message: string) => void;
}) {
  const { membership, user } = useAuth();
  const [dialog, setDialog] = useState<Dialogs>(null);

  const actor: MemberActor = useMemo(
    () => ({
      userId: user?.id ?? null,
      team: membership?.team ?? null,
      role: membership?.role ?? "member",
      grants: (membership?.permissions ?? {}) as PermissionGrants,
    }),
    [user?.id, membership?.team, membership?.role, membership?.permissions],
  );

  const rows = useMemo(
    () =>
      members.map((member) => ({
        member,
        state: memberActionState(actor, member, members),
        isSelf: member.userId === actor.userId,
      })),
    [actor, members],
  );

  const actions = (row: (typeof rows)[number]) => (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={!row.state.changeRole.allowed}
        title={
          row.state.changeRole.allowed ? undefined : row.state.changeRole.reason
        }
        onClick={() => setDialog({ kind: "role", member: row.member })}
      >
        Change role
      </Button>
      <Button
        size="sm"
        variant="outline"
        className="text-deny"
        disabled={!row.state.remove.allowed}
        title={row.state.remove.allowed ? undefined : row.state.remove.reason}
        onClick={() => setDialog({ kind: "remove", member: row.member })}
      >
        Remove
      </Button>
    </>
  );

  const roleBadge = (member: MemberRow, isSelf: boolean) => (
    <span className="inline-flex items-center gap-2">
      <Badge variant="outline">{roleLabel(member.role)}</Badge>
      {isSelf ? <span className="text-xs text-muted-foreground">You</span> : null}
    </span>
  );

  return (
    <section className="border border-border bg-card" aria-label="Members">
      <ResponsiveTable
        list={
          <DataList>
            {rows.length === 0 ? <DataListEmpty>No members yet.</DataListEmpty> : null}
            {rows.map((row) => (
              <DataListRow
                key={row.member.membershipId}
                title={row.member.name}
                status={roleBadge(row.member, row.isSelf)}
                meta={
                  <>
                    <div>{row.member.email}</div>
                    <div className="font-mono">Team: {row.member.team ?? "—"}</div>
                  </>
                }
                actions={actions(row)}
              />
            ))}
          </DataList>
        }
        table={
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="font-mono text-[10px] uppercase tracking-wider">User</TableHead>
                <TableHead className="font-mono text-[10px] uppercase tracking-wider">Role</TableHead>
                <TableHead className="font-mono text-[10px] uppercase tracking-wider">Team</TableHead>
                <TableHead className="text-right font-mono text-[10px] uppercase tracking-wider">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.member.membershipId}>
                  <TableCell>
                    <div className="font-medium">{row.member.name}</div>
                    <div className="text-xs text-muted-foreground">{row.member.email}</div>
                  </TableCell>
                  <TableCell>{roleBadge(row.member, row.isSelf)}</TableCell>
                  <TableCell className="font-mono text-[12px] text-muted-foreground">
                    {row.member.team ?? "—"}
                  </TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-2">{actions(row)}</div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        }
      />

      <ChangeRoleDialog
        actor={actor}
        member={dialog?.kind === "role" ? dialog.member : null}
        onClose={() => setDialog(null)}
        onSaved={async (message) => {
          setDialog(null);
          onNotice(message);
          await onChanged();
        }}
      />
      <RemoveMemberDialog
        member={dialog?.kind === "remove" ? dialog.member : null}
        onClose={() => setDialog(null)}
        onRemoved={onChanged}
      />
    </section>
  );
}

function ChangeRoleDialog({
  actor,
  member,
  onClose,
  onSaved,
}: {
  actor: MemberActor;
  member: MemberRow | null;
  onClose: () => void;
  onSaved: (message: string) => Promise<void>;
}) {
  return (
    <ResponsiveDialog
      open={member !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Change role"
      description={member ? `${member.name} (${member.email})` : undefined}
    >
      {member ? (
        <ChangeRoleForm
          key={member.membershipId}
          actor={actor}
          member={member}
          onCancel={onClose}
          onSaved={onSaved}
        />
      ) : null}
    </ResponsiveDialog>
  );
}

function ChangeRoleForm({
  actor,
  member,
  onCancel,
  onSaved,
}: {
  actor: MemberActor;
  member: MemberRow;
  onCancel: () => void;
  onSaved: (message: string) => Promise<void>;
}) {
  const { tenantId } = useAuth();
  const choices = roleChoicesFor(actor, member);
  const [role, setRole] = useState(member.role);
  const [team, setTeam] = useState(member.team ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const teamLocked = actor.role === "team_admin";
  const needsTeam = roleNeedsTeam(role);
  const unchanged =
    role === member.role && (!needsTeam || team.trim() === (member.team ?? ""));

  async function save() {
    if (!tenantId) return;
    setBusy(true);
    setError(null);
    try {
      await jacklineApi.updateMemberRole(tenantId, member.membershipId, {
        role,
        ...(needsTeam ? { team: team.trim() || null } : {}),
      });
      await onSaved(`${member.name} is now ${roleLabel(role).toLowerCase()}.`);
    } catch (err) {
      setError(errorMessage(err, "Could not change the role"));
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <Field label="Role" htmlFor="member-role">
        <FieldSelect
          id="member-role"
          value={role}
          onChange={(e) => setRole(e.target.value)}
        >
          {choices.map((r) => (
            <option key={r} value={r}>
              {roleLabel(r)}
            </option>
          ))}
        </FieldSelect>
      </Field>
      {needsTeam ? (
        <Field label={role === "team_admin" ? "Team (required)" : "Team"} htmlFor="member-team">
          <Input
            id="member-team"
            value={team}
            disabled={teamLocked}
            onChange={(e) => setTeam(e.target.value)}
            placeholder="e.g. platform"
          />
        </Field>
      ) : (
        <p className="text-xs text-muted-foreground">
          Owners and admins apply to the whole organization, so they have no team.
        </p>
      )}
      {role === "owner" ? (
        <p className="text-sm text-muted-foreground">
          Owners can manage everything, including other owners and billing-level settings.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-deny">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button onClick={save} disabled={busy || unchanged}>
          {busy ? "Saving…" : "Save role"}
        </Button>
      </div>
    </div>
  );
}

function RemoveMemberDialog({
  member,
  onClose,
  onRemoved,
}: {
  member: MemberRow | null;
  onClose: () => void;
  onRemoved: () => Promise<void>;
}) {
  return (
    <ResponsiveDialog
      open={member !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Remove member"
      description={member ? `${member.name} (${member.email})` : undefined}
    >
      {member ? (
        <RemoveMemberForm
          key={member.membershipId}
          member={member}
          onClose={onClose}
          onRemoved={onRemoved}
        />
      ) : null}
    </ResponsiveDialog>
  );
}

function RemoveMemberForm({
  member,
  onClose,
  onRemoved,
}: {
  member: MemberRow;
  onClose: () => void;
  onRemoved: () => Promise<void>;
}) {
  const { tenantId } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RemovedMemberResult | null>(null);

  async function remove() {
    if (!tenantId) return;
    setBusy(true);
    setError(null);
    try {
      const removed = await jacklineApi.removeMember(tenantId, member.membershipId);
      setResult(removed);
      await onRemoved();
    } catch (err) {
      setError(errorMessage(err, "Could not remove the member"));
    } finally {
      setBusy(false);
    }
  }

  if (result) {
    return (
      <div className="space-y-4">
        <p className="text-sm">{member.name} was removed. Revoked right away:</p>
        <ul className="list-disc space-y-1 pl-5 text-sm" data-testid="removal-summary">
          {removalSummary(result).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <div className="flex justify-end">
          <Button onClick={onClose}>Done</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <p className="text-sm">Removing {member.name} takes effect immediately:</p>
      <ul className="list-disc space-y-1 pl-5 text-sm">
        <li>Their connections are disabled and their gateway tokens deleted.</li>
        <li>Their OAuth tokens are revoked, so agents acting as them stop working.</li>
        <li>If this is their only organization, they are signed out everywhere.</li>
      </ul>
      <p className="text-xs text-muted-foreground">
        Their audit history is kept. You can invite them again later, but disabled connections stay disabled.
      </p>
      {error ? (
        <p role="alert" className="text-sm text-deny">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button variant="destructive" onClick={remove} disabled={busy}>
          {busy ? "Removing…" : "Remove member"}
        </Button>
      </div>
    </div>
  );
}
