// 初版: Claude Code / Opus 5.5 / 2026-12-05 (#495)
//
// 保存した `.tepst`（ZIP）の中身を、E2E で確かめるために読む。製品の読み込み（tepst-native）とは別の実装で読み、保存した ZIP の
// エントリ名と中身を、製品のコードを通さずに見る。中央ディレクトリから名前・圧縮の方式・大きさを読み、無圧縮と Deflate だけを扱う
// （ZIP64・暗号化は扱わない。どちらも Tepst の保存では使わない）。

import { inflateRawSync } from 'node:zlib'

const END_OF_CENTRAL_DIRECTORY = 0x06054b50
const CENTRAL_DIRECTORY_HEADER = 0x02014b50
const LOCAL_FILE_HEADER = 0x04034b50

/** ZIP のエントリの名前と、展開した中身を、ZIP に書いた順に返す。同じ名前のエントリがあれば投げる */
export const readZipEntries = (zip: Buffer): Map<string, Buffer> => {
  // 末尾のコメントは最大 65535 バイト
  let end = -1
  for (let offset = zip.length - 22; offset >= Math.max(0, zip.length - 22 - 65535); offset -= 1) {
    if (zip.readUInt32LE(offset) === END_OF_CENTRAL_DIRECTORY) {
      end = offset
      break
    }
  }
  if (end < 0) throw new Error('ZIP の終端が見つかりません')
  const count = zip.readUInt16LE(end + 10)
  let offset = zip.readUInt32LE(end + 16)
  const entries = new Map<string, Buffer>()
  for (let index = 0; index < count; index += 1) {
    if (zip.readUInt32LE(offset) !== CENTRAL_DIRECTORY_HEADER) throw new Error('ZIP の中央ディレクトリが壊れています')
    const method = zip.readUInt16LE(offset + 10)
    const compressedSize = zip.readUInt32LE(offset + 20)
    const size = zip.readUInt32LE(offset + 24)
    const nameLength = zip.readUInt16LE(offset + 28)
    const extraLength = zip.readUInt16LE(offset + 30)
    const commentLength = zip.readUInt16LE(offset + 32)
    const localOffset = zip.readUInt32LE(offset + 42)
    const name = zip.toString('utf8', offset + 46, offset + 46 + nameLength)
    if (zip.readUInt32LE(localOffset) !== LOCAL_FILE_HEADER) throw new Error(`ZIP のエントリが壊れています: ${name}`)
    const dataStart = localOffset + 30 + zip.readUInt16LE(localOffset + 26) + zip.readUInt16LE(localOffset + 28)
    const raw = zip.subarray(dataStart, dataStart + compressedSize)
    let data: Buffer
    if (method === 0) data = Buffer.from(raw)
    else if (method === 8) data = inflateRawSync(raw)
    else throw new Error(`扱えない圧縮の方式です: ${String(method)}（${name}）`)
    if (data.length !== size) throw new Error(`ZIP のエントリの大きさが合いません: ${name}`)
    // 同じ名前を 2 回書いた ZIP は、Map で黙って上書きせず、壊れたものとして扱う
    if (entries.has(name)) throw new Error(`ZIP に同じ名前のエントリが 2 つあります: ${name}`)
    entries.set(name, data)
    offset += 46 + nameLength + extraLength + commentLength
  }
  return entries
}
