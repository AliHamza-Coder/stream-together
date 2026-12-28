import React, { useState } from "react";
import useChannel from "context/ChannelContext";
import Button from "components/Button";
import Input from "components/Input";

const CreateChannel = () => {
  const [channelName, setChannelName] = useState<any>("");
  const [makeInviteAdmin, setMakeInviteAdmin] = useState(true);
  const { createChannel, status } = useChannel();
  const loading = status === "loading";

  const onFormSubmit = (e) => {
    e.preventDefault();
    const name = channelName.trim();
    if (!name || loading) return;
    createChannel(name, makeInviteAdmin ? "admin" : "member");
  };

  return (
    <div className="bg-primary text-secondary w-[350px] rounded flex flex-col p-8">
      <h2 className="text-center text-xl mb-10 font-semibold">
        Create a Channel
      </h2>
      <form onSubmit={onFormSubmit} className="flex flex-col gap-7 flex-grow">
        <div>
          <label>Channel Name:</label>
          <Input
            autoFocus
            setValue={(val) => setChannelName(val.trimStart())}
            value={channelName}
            type="text"
            placeholder="Type Channel Name"
            className="mt-1"
          />
        </div>
        <div className="rounded-lg border border-neutral-700 bg-neutral-900/40 p-3 text-xs leading-relaxed text-neutral-400">
          <p className="font-semibold text-secondary">Private channel</p>
          <p className="mt-1">
            Only people with the invite link can join. You will be the creator
            and admin of this channel.
          </p>
          <label className="mt-3 flex cursor-pointer items-center gap-2 text-secondary">
            <input
              type="checkbox"
              checked={makeInviteAdmin}
              onChange={(e) => setMakeInviteAdmin(e.target.checked)}
              className="h-4 w-4 rounded border-neutral-600 accent-cta"
            />
            <span>Make invited members admin</span>
          </label>
        </div>
        <Button type="cta" loading={loading} disabled={!channelName.trim()}>
          {loading ? "Creating..." : "Create Channel"}
        </Button>
      </form>
    </div>
  );
};

export default CreateChannel;
