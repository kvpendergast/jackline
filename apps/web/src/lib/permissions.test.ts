import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ROLES_FOR_TEST, subjectFor } from "./permissions.fixtures.js";
import { assignableClientRoles, assignableRoles, canWith, roleLabel } from "./permissions.js";

describe("canWith", () => {
  it("owner can do tenant-wide things, member cannot", () => {
    const owner = subjectFor("owner");
    const member = subjectFor("member");
    assert.equal(canWith(owner, "secrets:reveal"), true);
    assert.equal(canWith(member, "secrets:reveal"), false);
    assert.equal(canWith(member, "secrets:read"), false);
    assert.equal(canWith(member, "oauth_apps:read"), false);
    assert.equal(canWith(owner, "platform_email:manage"), false, "operator tier is not a role");
  });

  it("applies own scope to resources", () => {
    const member = subjectFor("member", { userId: "u1" });
    assert.equal(canWith(member, "connections:read"), true);
    assert.equal(canWith(member, "connections:read", { ownerUserId: "u1" }), true);
    assert.equal(canWith(member, "connections:read", { ownerUserId: "u2" }), false);
    assert.equal(canWith(member, "connection_credentials:create", { ownerUserId: "u2" }), false);
  });

  it("applies team scope to resources", () => {
    const teamAdmin = subjectFor("team_admin", { userId: "t1", team: "red" });
    assert.equal(canWith(teamAdmin, "members:remove", { ownerUserId: "x", team: "red" }), true);
    assert.equal(canWith(teamAdmin, "members:remove", { ownerUserId: "x", team: "blue" }), false);
    assert.equal(canWith(teamAdmin, "members:remove", { ownerUserId: "x", team: null }), false);
    assert.equal(canWith(teamAdmin, "secrets:read"), false);
  });

  it("every role's grants match the server policy", () => {
    for (const role of ROLES_FOR_TEST) {
      const subject = subjectFor(role);
      assert.equal(canWith(subject, "chat:use"), true, role);
    }
  });

  it("labels roles", () => {
    assert.equal(roleLabel("team_admin"), "Team admin");
    assert.equal(roleLabel("custom"), "custom");
  });
  it("lists the roles each actor may grant", () => {
    const base = { userId: "u1" };
    assert.deepEqual(assignableRoles({ ...base, role: "owner", team: null }), [
      "owner",
      "admin",
      "team_admin",
      "member",
    ]);
    assert.deepEqual(assignableRoles({ ...base, role: "admin", team: null }), [
      "admin",
      "team_admin",
      "member",
    ]);
    assert.deepEqual(assignableRoles({ ...base, role: "team_admin", team: "red" }), [
      "team_admin",
      "member",
    ]);
    assert.deepEqual(assignableRoles({ ...base, role: "member", team: null }), []);
  });
});

describe("assignableClientRoles", () => {
  it("matches assignableRoles, and lets members choose member", () => {
    const base = { userId: "u1" };
    assert.deepEqual(assignableClientRoles({ ...base, role: "owner", team: null }), [
      "owner",
      "admin",
      "team_admin",
      "member",
    ]);
    assert.deepEqual(assignableClientRoles({ ...base, role: "admin", team: null }), [
      "admin",
      "team_admin",
      "member",
    ]);
    assert.deepEqual(assignableClientRoles({ ...base, role: "member", team: null }), [
      "member",
    ]);
  });
});

