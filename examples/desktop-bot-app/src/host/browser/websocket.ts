import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE = 24 * 1024 * 1024;

export interface ViewerSocket {
  send(value: unknown): void;
  close(): void;
}

export function upgradeViewer(
  request: IncomingMessage,
  stream: Duplex,
  head: Buffer,
  connect: (socket: ViewerSocket) => (message: unknown) => void,
  disconnect: (socket: ViewerSocket) => void,
): void {
  const key = request.headers['sec-websocket-key'];
  if (request.method !== 'GET' || request.headers.upgrade?.toLowerCase() !== 'websocket'
    || request.headers['sec-websocket-version'] !== '13' || typeof key !== 'string'
    || !/^[A-Za-z0-9+/]{22}==$/.test(key)) {
    stream.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    return;
  }
  const accept = createHash('sha1').update(key + GUID).digest('base64');
  stream.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);

  const send = (opcode: number, bytes: Buffer) => {
    const header = Buffer.alloc(bytes.length < 126 ? 2 : bytes.length <= 65535 ? 4 : 10);
    header[0] = 0x80 | opcode;
    if (header.length === 2) header[1] = bytes.length;
    else if (header.length === 4) { header[1] = 126; header.writeUInt16BE(bytes.length, 2); }
    else { header[1] = 127; header.writeBigUInt64BE(BigInt(bytes.length), 2); }
    stream.write(Buffer.concat([header, bytes]));
  };
  const close = (code: number) => {
    if (stream.writableEnded) return;
    const bytes = Buffer.alloc(2);
    bytes.writeUInt16BE(code);
    send(8, bytes);
    stream.end();
  };
  const socket = { send: (value: unknown) => { if (!stream.writableEnded) send(1, Buffer.from(JSON.stringify(value))); }, close: () => close(1001) };
  const receive = connect(socket);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const chunks: Buffer[] = [];
  let buffered = 0;
  let header: { length: number; mask: Buffer; fin: boolean; opcode: number } | undefined;
  const take = (length: number): Buffer => {
    if (length === 0) return Buffer.alloc(0);
    buffered -= length;
    const result: Buffer[] = [];
    while (length > 0) {
      const chunk = chunks[0]!;
      if (chunk.length > length) {
        result.push(chunk.subarray(0, length));
        chunks[0] = chunk.subarray(length);
        break;
      }
      result.push(chunks.shift()!);
      length -= chunk.length;
    }
    return result.length === 1 ? result[0]! : Buffer.concat(result);
  };
  let fragments: Buffer[] = [];
  let fragmentedLength = 0;
  stream.on('error', () => stream.destroy());
  stream.once('close', () => disconnect(socket));
  const parse = (chunk: Buffer) => {
    if (!chunk.length) return;
    chunks.push(chunk);
    buffered += chunk.length;
    while (!stream.writableEnded) {
      if (!header) {
        if (buffered < 2) return;
        const first = chunks[0]![0]!;
        const second = (chunks[0]!.length > 1 ? chunks[0]![1] : chunks[1]![0])!;
        const fin = (first & 128) !== 0;
        const opcode = first & 15;
        const control = opcode >= 8;
        const marker = second & 127;
        if ((first & 112) !== 0 || (second & 128) === 0 || ![0, 1, 8, 9, 10].includes(opcode)
          || (control && (!fin || marker > 125))) return close(1002);
        const offset = marker === 126 ? 4 : marker === 127 ? 10 : 2;
        if (buffered < offset + 4) return;
        const bytes = take(offset + 4);
        const length = offset === 4 ? bytes.readUInt16BE(2) : offset === 10 ? Number(bytes.readBigUInt64BE(2)) : marker;
        if ((offset === 4 && length < 126) || (offset === 10 && length <= 65535)) return close(1002);
        if (length + fragmentedLength > MAX_MESSAGE) return close(1009);
        header = { length, mask: bytes.subarray(offset), fin, opcode };
      }
      const { fin, opcode, length, mask } = header;
      if (buffered < length) return;
      const data = take(length);
      header = undefined;
      for (let i = 0; i < data.length; i++) data[i] = data[i]! ^ mask[i % 4]!;
      if (opcode === 8) {
        if (data.length === 1) return close(1002);
        send(8, data);
        stream.end();
        return;
      }
      if (opcode === 9) { send(10, data); continue; }
      if (opcode === 10) continue;
      if ((opcode === 0) !== (fragments.length > 0)) return close(1002);
      if (!fin || opcode === 0) {
        fragments.push(data);
        fragmentedLength += data.length;
        if (!fin) continue;
      }
      let message: unknown;
      try { message = JSON.parse(decoder.decode(fragments.length ? Buffer.concat(fragments) : data)); }
      catch { return close(1007); }
      fragments = [];
      fragmentedLength = 0;
      receive(message);
    }
  };
  stream.on('data', parse);
  if (head.length) parse(head);
}
