// §5.4 — Google Groups Source Provider

import { admin_directory_v1 } from "@googleapis/admin";
import { JWT } from "google-auth-library";
import { GoogleGroupsClient, GroupMember, normalizeEmail } from "../types";
import { withRetry, DEFAULT_RETRY_OPTIONS } from "../utils/retry";

export function createGoogleClient(
  serviceAccountKeyBase64: string,
  adminEmail: string
): GoogleGroupsClient {
  const keyJson = Buffer.from(serviceAccountKeyBase64, "base64").toString(
    "utf-8"
  );
  const key = JSON.parse(keyJson) as {
    client_email: string;
    private_key: string;
  };

  const auth = new JWT({
    email: key.client_email,
    key: key.private_key,
    scopes: [
      "https://www.googleapis.com/auth/admin.directory.group.member.readonly",
    ],
    subject: adminEmail,
  });

  const admin = new admin_directory_v1.Admin({ auth });

  return {
    async listMembers(groupEmail: string): Promise<GroupMember[]> {
      const members: GroupMember[] = [];
      let pageToken: string | undefined;

      do {
        const response = await withRetry(
          () =>
            admin.members.list({
              groupKey: groupEmail,
              maxResults: 200,
              ...(pageToken ? { pageToken } : {}),
            }),
          DEFAULT_RETRY_OPTIONS
        );

        const responseMembers = response.data.members;
        if (responseMembers) {
          for (const member of responseMembers) {
            if (
              member.status === "ACTIVE" &&
              typeof member.email === "string" &&
              member.email.length > 0 &&
              typeof member.role === "string" &&
              member.role.length > 0
            ) {
              members.push({
                email: normalizeEmail(member.email),
                role: member.role as GroupMember["role"],
              });
            }
          }
        }

        pageToken = response.data.nextPageToken ?? undefined;
      } while (pageToken);

      return members;
    },
  };
}
