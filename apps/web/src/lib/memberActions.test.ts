import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { memberActionState, removalSummary, roleChoicesFor, type MemberActor, type MemberRow } from "./memberActions";
import { subjectFor } from "./permissions.fixtures";

const row = (over: Partial<MemberRow> & { role: string }): MemberRow => ({
  membershipId: `m-${over.userId ?? "x"}`,
  userId: "u-other",
  email: "person@example.com",
  name: "Person",
  team: null,
  ...over,
});

function actorOf(role: "owner" | "admin" | "team_admin" | "member", team?: string): MemberActor {
  return { ...subjectFor(role, { userId: "me", ...(team ? { team } : {}) }), role };
}

describe("memberActionState", () => {
  const owner = row({ userId: "me", role: "owner" });
  const coOwner = row({ userId: "o2", role: "owner" });
  const admin = row({ userId: "a1", role: "admin" });
  const red = row({ userId: "r1", role: "member", team: "red" });
  const redLead = row({ userId: "r2", role: "team_admin", team: "red" });
  const blue = row({ userId: "b1", role: "member", team: "blue" });
  const all = [owner, coOwner, admin, red, redLead, blue];

  it("lets owners manage everyone except themselves", () => {
    const a = actorOf("owner");
    assert.equal(memberActionState(a, admin, all).changeRole.allowed, true);
    assert.equal(memberActionState(a, coOwner, all).remove.allowed, true);
    const self = memberActionState(a, owner, all);
    assert.deepEqual(self.changeRole, { allowed: false, reason: "You cannot change your own role" });
    assert.deepEqual(self.remove, { allowed: false, reason: "You cannot remove yourself" });
  });

  it("stops admins from touching owners", () => {
    const a = actorOf("admin");
    const state = memberActionState(a, coOwner, all);
    assert.equal(state.changeRole.allowed, false);
    assert.equal(state.remove.allowed, false);
    assert.equal(memberActionState(a, red, all).remove.allowed, true);
  });

  it("disables the only remaining owner", () => {
    const a = actorOf("owner");
    const solo = [row({ userId: "o1", role: "owner" }), admin];
    const state = memberActionState(a, solo[0]!, solo);
    assert.equal(state.changeRole.allowed, false);
    assert.equal(state.remove.allowed, false);
  });

  it("keeps team admins inside their team and to removing plain members", () => {
    const a = actorOf("team_admin", "red");
    assert.equal(memberActionState(a, red, all).changeRole.allowed, true);
    assert.equal(memberActionState(a, red, all).remove.allowed, true);
    assert.equal(memberActionState(a, blue, all).changeRole.allowed, false);
    assert.equal(memberActionState(a, blue, all).remove.allowed, false);
    assert.equal(memberActionState(a, admin, all).changeRole.allowed, false);
    const peer = memberActionState(a, redLead, all);
    assert.equal(peer.changeRole.allowed, true);
    assert.deepEqual(peer.remove, { allowed: false, reason: "Team admins can only remove members" });
  });

  it("disables everything for plain members", () => {
    const a = actorOf("member");
    const state = memberActionState(a, red, all);
    assert.equal(state.changeRole.allowed, false);
    assert.equal(state.remove.allowed, false);
  });
});

describe("roleChoicesFor", () => {
  const target = row({ userId: "t", role: "member", team: "red" });
  it("offers each actor only roles they may grant", () => {
    assert.deepEqual(roleChoicesFor(actorOf("owner"), target), ["owner", "admin", "team_admin", "member"]);
    assert.deepEqual(roleChoicesFor(actorOf("admin"), target), ["admin", "team_admin", "member"]);
    assert.deepEqual(roleChoicesFor(actorOf("team_admin", "red"), target), ["team_admin", "member"]);
  });
});

describe("removalSummary", () => {
  it("reports counts and session outcome", () => {
    const lines = removalSummary({
      connectionsDisabled: 1,
      gatewayTokensRevoked: 2,
      oauthTokensRevoked: 0,
      sessionsEnded: true,
    });
    assert.equal(lines[0], "1 connection disabled");
    assert.equal(lines[1], "2 gateway tokens revoked");
    assert.equal(lines[2], "0 OAuth tokens revoked");
    assert.match(lines[3]!, /Signed out everywhere/);
    assert.match(
      removalSummary({ connectionsDisabled: 0, gatewayTokensRevoked: 0, oauthTokensRevoked: 0, sessionsEnded: false })[3]!,
      /another organization/,
    );
  });
});
