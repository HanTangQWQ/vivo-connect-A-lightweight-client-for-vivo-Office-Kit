'use strict';

/**
 * Lightweight chunk-backed byte queue for high-frequency binary stream parsers.
 * Avoids O(N^2) Buffer.concat() reallocations and prevents subarray() from pinning
 * consumed socket slabs in memory.
 */
class BufferQueue {
  constructor() {
    this._chunks = [];
    this._headOffset = 0;
    this._length = 0;
  }

  get length() {
    return this._length;
  }

  push(chunk) {
    if (!chunk || chunk.length === 0) return;
    const buf = Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    if (buf.length === 0) return;
    this._chunks.push(buf);
    this._length += buf.length;
  }

  clear() {
    this._chunks.length = 0;
    this._headOffset = 0;
    this._length = 0;
  }

  peekUInt8(offset = 0) {
    if (offset < 0 || offset >= this._length) {
      throw new RangeError(`BufferQueue offset out of range: ${offset} (length=${this._length})`);
    }
    const first = this._chunks[0];
    const firstPos = this._headOffset + offset;
    if (firstPos < first.length) {
      return first[firstPos];
    }
    let rem = firstPos - first.length;
    for (let i = 1; i < this._chunks.length; i += 1) {
      const c = this._chunks[i];
      if (rem < c.length) return c[rem];
      rem -= c.length;
    }
    throw new RangeError(`BufferQueue offset out of range: ${offset}`);
  }

  peekBytes(offset, len) {
    if (offset < 0 || len < 0 || offset + len > this._length) {
      throw new RangeError(`BufferQueue slice out of range: offset=${offset}, len=${len}, length=${this._length}`);
    }
    if (len === 0) return Buffer.alloc(0);

    let chunkIdx = 0;
    let pos = this._headOffset + offset;
    while (chunkIdx < this._chunks.length && pos >= this._chunks[chunkIdx].length) {
      pos -= this._chunks[chunkIdx].length;
      chunkIdx += 1;
    }
    const startChunk = this._chunks[chunkIdx];
    if (pos + len <= startChunk.length) {
      return startChunk.subarray(pos, pos + len);
    }

    const out = Buffer.allocUnsafe(len);
    let written = 0;
    while (written < len && chunkIdx < this._chunks.length) {
      const c = this._chunks[chunkIdx];
      const avail = c.length - pos;
      const toCopy = Math.min(avail, len - written);
      c.copy(out, written, pos, pos + toCopy);
      written += toCopy;
      chunkIdx += 1;
      pos = 0;
    }
    return out;
  }

  readUInt16BE(offset = 0) {
    if (offset < 0 || offset + 2 > this._length) {
      throw new RangeError(`BufferQueue readUInt16BE out of range: ${offset} (length=${this._length})`);
    }
    const first = this._chunks[0];
    const firstPos = this._headOffset + offset;
    if (firstPos + 2 <= first.length) {
      return first.readUInt16BE(firstPos);
    }
    return this.peekBytes(offset, 2).readUInt16BE(0);
  }

  readUInt32BE(offset = 0) {
    if (offset < 0 || offset + 4 > this._length) {
      throw new RangeError(`BufferQueue readUInt32BE out of range: ${offset} (length=${this._length})`);
    }
    const first = this._chunks[0];
    const firstPos = this._headOffset + offset;
    if (firstPos + 4 <= first.length) {
      return first.readUInt32BE(firstPos);
    }
    return this.peekBytes(offset, 4).readUInt32BE(0);
  }

  readBigUInt64BE(offset = 0) {
    if (offset < 0 || offset + 8 > this._length) {
      throw new RangeError(`BufferQueue readBigUInt64BE out of range: ${offset} (length=${this._length})`);
    }
    const first = this._chunks[0];
    const firstPos = this._headOffset + offset;
    if (firstPos + 8 <= first.length) {
      return first.readBigUInt64BE(firstPos);
    }
    return this.peekBytes(offset, 8).readBigUInt64BE(0);
  }

  skip(n) {
    if (n <= 0) return;
    if (n >= this._length) {
      this.clear();
      return;
    }
    let rem = n;
    while (rem > 0 && this._chunks.length > 0) {
      const head = this._chunks[0];
      const avail = head.length - this._headOffset;
      if (rem >= avail) {
        this._chunks.shift();
        this._headOffset = 0;
        rem -= avail;
      } else {
        this._headOffset += rem;
        rem = 0;
      }
    }
    this._length -= n;
  }

  /**
   * Consume and return a standalone Buffer of exact length `n`.
   * Always copies into an exact-sized Buffer so consumed socket slabs can be GC'd.
   */
  consume(n) {
    if (n < 0 || n > this._length) {
      throw new RangeError(`BufferQueue consume out of range: ${n} (length=${this._length})`);
    }
    if (n === 0) return Buffer.alloc(0);

    const out = Buffer.allocUnsafe(n);
    let written = 0;
    while (written < n && this._chunks.length > 0) {
      const head = this._chunks[0];
      const avail = head.length - this._headOffset;
      const need = n - written;
      const toCopy = Math.min(avail, need);
      head.copy(out, written, this._headOffset, this._headOffset + toCopy);
      written += toCopy;
      if (toCopy >= avail) {
        this._chunks.shift();
        this._headOffset = 0;
      } else {
        this._headOffset += toCopy;
      }
    }
    this._length -= n;
    if (this._length === 0) {
      this._chunks.length = 0;
      this._headOffset = 0;
    }
    return out;
  }

  forEachSlice(fromOffset, visitor) {
    if (fromOffset < 0) fromOffset = 0;
    if (fromOffset >= this._length || this._chunks.length === 0) return;

    let logicalOffset = 0;
    for (let i = 0; i < this._chunks.length; i += 1) {
      const buf = this._chunks[i];
      const baseStart = i === 0 ? this._headOffset : 0;
      const avail = buf.length - baseStart;
      if (logicalOffset + avail <= fromOffset) {
        logicalOffset += avail;
        continue;
      }
      const skipInChunk = Math.max(0, fromOffset - logicalOffset);
      const start = baseStart + skipInChunk;
      const sliceLogicalOffset = logicalOffset + skipInChunk;
      if (visitor(buf, start, buf.length, sliceLogicalOffset) === false) {
        return;
      }
      logicalOffset += avail;
    }
  }

  indexOf(pattern, fromOffset = 0) {
    const pat = Buffer.isBuffer(pattern) ? pattern : Buffer.from(String(pattern), 'utf8');
    const startOffset = fromOffset < 0 ? 0 : fromOffset;
    if (pat.length === 0) return Math.min(startOffset, this._length);
    if (this._length - startOffset < pat.length) return -1;

    const firstByte = pat[0];
    const patLen = pat.length;
    const maxStart = this._length - patLen;
    let found = -1;

    this.forEachSlice(startOffset, (buf, start, end, logicalOffset) => {
      if (logicalOffset > maxStart) return false;
      const limit = Math.min(end, start + (maxStart - logicalOffset) + 1);

      // Fast path when pattern fits completely within this chunk
      if (patLen <= end - start) {
        const innerIdx = buf.indexOf(pat, start);
        if (innerIdx !== -1) {
          const cand = logicalOffset + (innerIdx - start);
          if (cand <= maxStart) {
            found = cand;
            return false;
          }
        }
      }

      // Check tail boundary bytes where a match could straddle into the next chunk
      const boundaryStart = Math.max(start, end - (patLen - 1));
      for (let pos = boundaryStart; pos < limit; pos += 1) {
        if (buf[pos] !== firstByte) continue;
        const cand = logicalOffset + (pos - start);
        let matched = true;
        for (let k = 1; k < patLen; k += 1) {
          if (this.peekUInt8(cand + k) !== pat[k]) {
            matched = false;
            break;
          }
        }
        if (matched) {
          found = cand;
          return false;
        }
      }
      return true;
    });

    return found;
  }
}

module.exports = { BufferQueue };
