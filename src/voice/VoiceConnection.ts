import { Readable } from 'stream';
import {
  Room,
  RoomEvent,
  AudioSource,
  LocalAudioTrack,
  AudioFrame,
  TrackPublishOptions,
} from '@livekit/rtc-node';

const SAMPLE_RATE = 48000;
const NUM_CHANNELS = 2;
const SAMPLES_PER_CHANNEL = 480; // 10ms @ 48kHz
const BYTES_PER_FRAME = SAMPLES_PER_CHANNEL * NUM_CHANNELS * 2; // Int16 = 2 bytes

export class VoiceConnection {
  readonly channelId: string;
  readonly serverId: string;

  isPlaying = false;

  private room: Room;
  private audioSource: AudioSource | null = null;
  private publishedTrackSid: string | null = null;
  private stopRequested = false;

  constructor(channelId: string, serverId: string) {
    this.channelId = channelId;
    this.serverId = serverId;
    this.room = new Room();
  }

  async connect(wsUrl: string, token: string): Promise<void> {
    await this.room.connect(wsUrl, token);

    this.room.on(RoomEvent.Disconnected, () => {
      this.isPlaying = false;
      this.audioSource = null;
      this.publishedTrackSid = null;
    });
  }

  /**
   * Plays a raw PCM stream into the voice channel.
   * The stream must emit signed 16-bit little-endian PCM at 48kHz stereo.
   * Use createYoutubeStream() or createFileStream() from the voice utilities.
   */
  async play(pcmStream: Readable): Promise<void> {
    if (this.isPlaying) throw new Error('Already playing audio in this channel');

    this.isPlaying = true;
    this.stopRequested = false;

    const source = new AudioSource(SAMPLE_RATE, NUM_CHANNELS);
    const track = LocalAudioTrack.createAudioTrack('bot-audio', source);

    const publication = await this.room.localParticipant?.publishTrack(
      track,
      new TrackPublishOptions(),
    );
    this.publishedTrackSid = publication?.track?.sid ?? null;
    this.audioSource = source;

    try {
      let pending = Buffer.alloc(0);

      for await (const rawChunk of pcmStream) {
        if (this.stopRequested) break;

        const chunk = rawChunk as Buffer;
        pending = Buffer.concat([pending, chunk]);

        while (pending.length >= BYTES_PER_FRAME) {
          if (this.stopRequested) break;

          const slice = pending.subarray(0, BYTES_PER_FRAME);
          pending = pending.subarray(BYTES_PER_FRAME);

          // Copy to get a fresh ArrayBuffer with byteOffset 0 for Int16Array
          const copy = Buffer.allocUnsafe(BYTES_PER_FRAME);
          slice.copy(copy);

          const samples = new Int16Array(copy.buffer, 0, BYTES_PER_FRAME / 2);
          await source.captureFrame(
            new AudioFrame(samples, SAMPLE_RATE, NUM_CHANNELS, SAMPLES_PER_CHANNEL),
          );
        }
      }
    } finally {
      this.isPlaying = false;
      this.stopRequested = false;

      if (this.publishedTrackSid) {
        await this.room.localParticipant
          ?.unpublishTrack(this.publishedTrackSid)
          .catch(() => {});
        this.publishedTrackSid = null;
      }

      await source.close().catch(() => {});
      this.audioSource = null;
    }
  }

  /**
   * Stops ongoing playback. play() will resolve shortly after calling this.
   */
  stop(): void {
    this.stopRequested = true;
  }

  async disconnect(): Promise<void> {
    this.stop();
    await this.room.disconnect();
  }
}
