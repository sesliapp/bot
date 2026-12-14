import { Readable } from 'stream';
import { VoiceConnection } from './VoiceConnection';
import { BotApiError } from '../rest/RestClient';
import type { RestClient } from '../rest/RestClient';

interface JoinResponse {
  token: string;
  wsUrl: string;
  roomName: string;
}

export class VoiceClient {
  private readonly connections = new Map<string, VoiceConnection>();

  constructor(private readonly rest: RestClient) {}

  /**
   * Returns the channelId and serverId of the voice channel the given user
   * is currently in, or null if the user is not in any channel.
   *
   * The bot must be installed on the same server as the user.
   */
  async getUserChannel(userId: string): Promise<{ channelId: string; serverId: string } | null> {
    try {
      return await this.rest.get<{ channelId: string; serverId: string }>(
        `/bot/voice/users/${userId}/channel`,
      );
    } catch (error) {
      if (error instanceof BotApiError && error.status === 404) return null;
      throw error;
    }
  }

  /**
   * Joins a voice channel. Returns the active VoiceConnection.
   * If already in the channel, returns the existing connection.
   */
  async join(channelId: string): Promise<VoiceConnection> {
    const existing = this.connections.get(channelId);
    if (existing) return existing;

    const { token, wsUrl, roomName } = await this.rest.post<JoinResponse>(
      `/bot/voice/channels/${channelId}/join`,
    );

    const connection = new VoiceConnection(channelId, roomName);
    await connection.connect(wsUrl, token);
    this.connections.set(channelId, connection);

    return connection;
  }

  /**
   * Leaves a voice channel and cleans up the connection.
   */
  async leave(channelId: string): Promise<void> {
    const connection = this.connections.get(channelId);
    if (!connection) return;

    this.connections.delete(channelId);
    await connection.disconnect();
    await this.rest.post(`/bot/voice/channels/${channelId}/leave`).catch(() => {});
  }

  /**
   * Leaves all active voice connections. Useful for cleanup on bot shutdown.
   */
  async leaveAll(): Promise<void> {
    await Promise.all(
      Array.from(this.connections.keys()).map((channelId) => this.leave(channelId)),
    );
  }

  /**
   * Plays audio in a voice channel. Joins the channel first if not already in it.
   * The stream must emit signed 16-bit LE PCM at 48kHz stereo.
   *
   * @example
   * const stream = createYoutubeStream('https://youtu.be/...');
   * await client.voice.playIn(channelId, stream);
   */
  async playIn(channelId: string, pcmStream: Readable): Promise<void> {
    const connection = await this.join(channelId);
    await connection.play(pcmStream);
  }

  /**
   * Stops ongoing playback in a voice channel, if the bot is currently playing there.
   * The pending play()/playIn() call resolves shortly after this is called — it does
   * not leave the channel, call leave() separately if that's also wanted.
   *
   * @returns true if playback was stopped, false if the bot wasn't playing there.
   */
  stop(channelId: string): boolean {
    const connection = this.connections.get(channelId);
    if (!connection || !connection.isPlaying) return false;

    connection.stop();
    return true;
  }
}
