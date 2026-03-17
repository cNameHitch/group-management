import { vi } from "vitest";
import {
  GroupMember,
  GitHubUsername,
  SlackUserId,
  NormalizedEmail,
  IdentityMapping,
  GoogleGroupsClient,
  GitHubTeamClient,
  SlackUserGroupClient,
} from "../types";

export function mockGoogleClient(
  members: GroupMember[]
): GoogleGroupsClient {
  return {
    listMembers: vi
      .fn<() => Promise<GroupMember[]>>()
      .mockResolvedValue(members),
  };
}

export function mockGitHubState(currentMembers: GitHubUsername[]) {
  return {
    getCurrentMembers: vi
      .fn<() => Promise<GitHubUsername[]>>()
      .mockResolvedValue(currentMembers),
    resolveUsername: vi.fn<
      (
        email: NormalizedEmail,
        identityMap: Record<NormalizedEmail, IdentityMapping>
      ) => Promise<GitHubUsername | null>
    >(),
    addMember: vi
      .fn<(username: GitHubUsername) => Promise<void>>()
      .mockResolvedValue(undefined),
    removeMember: vi
      .fn<(username: GitHubUsername) => Promise<void>>()
      .mockResolvedValue(undefined),
  };
}

export function mockSlackState(currentMembers: SlackUserId[]) {
  return {
    getUsergroupId: vi
      .fn<() => Promise<string>>()
      .mockResolvedValue("S01"),
    resolveUserId: vi.fn<
      (
        email: NormalizedEmail,
        identityMap: Record<NormalizedEmail, IdentityMapping>
      ) => Promise<SlackUserId | null>
    >(),
    getCurrentMembers: vi
      .fn<() => Promise<SlackUserId[]>>()
      .mockResolvedValue(currentMembers),
    updateMembers: vi
      .fn<(userIds: SlackUserId[]) => Promise<void>>()
      .mockResolvedValue(undefined),
  };
}
