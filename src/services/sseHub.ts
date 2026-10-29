import { Response } from "express";
import { randomUUID } from "crypto";

type PeerStream = {
  id: string;
  userId: string;
  roleId: string;
  response: Response; 
};

const streams = new Map<string, PeerStream>();

const writeEvent = (stream: PeerStream, event: string, data: unknown) => {
  const eventId = randomUUID();
  stream.response.write(`id: ${eventId}\n`);
  stream.response.write(`event: ${event}\n`);
  stream.response.write(`data: ${JSON.stringify(data)}\n\n`);
};

export const addPeerStream = (userId: string, roleId: string, response: Response) => {
  const stream: PeerStream = {
    id: randomUUID(),
    userId,
    roleId,
    response,
  };

  streams.set(stream.id, stream);
  writeEvent(stream, "connected", { connectedAt: new Date().toISOString() });

  const heartbeat = setInterval(() => {
    response.write(`: heartbeat ${Date.now()}\n\n`);
  }, 20_000);

  const remove = () => {
    clearInterval(heartbeat);
    streams.delete(stream.id);
  };

  response.on("close", remove);
  response.on("error", remove);
  return remove;
};

export const broadcastToRole = (roleId: string, event: string, data: unknown) => {
  for (const stream of streams.values()) {
    if (stream.roleId === roleId) writeEvent(stream, event, data);
  }
};

export const broadcastToUser = (userId: string, event: string, data: unknown) => {
  for (const stream of streams.values()) {
    if (stream.userId === userId) writeEvent(stream, event, data);
  }
};

