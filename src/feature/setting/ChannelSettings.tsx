import React from "react";
import useAuth from "context/AuthContext";
import useChannel from "context/ChannelContext";
import ChannelAddMember from "./ChannelAddMember";
import ChannelInfo from "./ChannelInfo";
import ChannelMembers from "./ChannelMembers";
import useMember from "context/MemberContext";
import ChannelInviteLink from "./ChannelInviteLink";

const ChannelSettings = () => {
  const { selectedChannel, channels, setInviteDefaultRole } = useChannel();
  const { userId } = useAuth();
  const { members } = useMember();
  const { role } =
    Object.values<any>(members).find(
      (member) =>
        member.user_id === userId &&
        Number(member.channel_id) === Number(selectedChannel)
    ) || {};
  const channel = channels[selectedChannel];
  const makeInviteAdmin = channel?.invite_default_role === "admin";

  return (
    <div className="w-full sm:border-l sm:border-neutral-700 sm:w-[37%] sm:min-w-[200px] sm:max-w-sm px-5 py-3 overflow-auto">
      <ChannelInfo {...{ role }} />
      {(role === "creator" || role === "admin") && (
        <>
          <ChannelInviteLink className="my-11" />
          {role === "creator" && (
            <label className="mb-8 flex cursor-pointer items-center gap-2 rounded-lg border border-neutral-700 bg-neutral-900/40 p-3 text-xs text-secondary">
              <input
                type="checkbox"
                checked={makeInviteAdmin}
                onChange={(e) =>
                  setInviteDefaultRole(e.target.checked ? "admin" : "member")
                }
                className="h-4 w-4 rounded border-neutral-600 accent-cta"
              />
              <span>Make invited members admin</span>
            </label>
          )}
          <ChannelAddMember />
        </>
      )}
      <ChannelMembers />
    </div>
  );
};

export default ChannelSettings;
