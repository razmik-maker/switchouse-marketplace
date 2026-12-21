import { spawn } from "node:child_process";
import { join } from "node:path";
import { existsSync } from "node:fs";

// Run one local inference batch. Private inputs travel over stdin only.
const program = `
import sys,json
import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer
texts,n=json.load(sys.stdin)
tok=Tokenizer.from_file("tokenizer.json")
tok.enable_truncation(max_length=96)
tok.enable_padding(pad_id=1,pad_token="<pad>")
opts=ort.SessionOptions()
opts.intra_op_num_threads=2
session=ort.InferenceSession("model.onnx",sess_options=opts,providers=["CPUExecutionProvider"])
v=[]
for start in range(0,len(texts),16):
    b=tok.encode_batch(texts[start:start+16])
    ids=np.array([e.ids for e in b],dtype=np.int64)
    mask=np.array([e.attention_mask for e in b],dtype=np.int64)
    out=session.run(None,dict(input_ids=ids,attention_mask=mask,token_type_ids=np.zeros_like(ids)))[0]
    v.extend((out*mask[:,:,None]).sum(axis=1))
v=np.array(v)
v/=np.maximum(np.linalg.norm(v,axis=1,keepdims=True),1e-9)
print(json.dumps((v[:n]@v[n:].T).round(4).tolist(),allow_nan=False))
`;
export const installed = (dir: string) =>
  ["env/bin/python", "tokenizer.json", "model.onnx"].every((file) =>
    existsSync(join(dir, file)),
  );
export async function similarities(
  dir: string,
  signals: string[],
  targets: string[],
) {
  if (!signals.length || !targets.length) return [];
  return new Promise<number[][]>((resolve, reject) => {
    const p = spawn(
      join(dir, "env/bin/python"),
      ["-I", "-X", "utf8", "-c", program],
      {
        cwd: dir,
        timeout: 45000,
        stdio: ["pipe", "pipe", "ignore"],
        env: { PATH: "/usr/bin:/bin", TOKENIZERS_PARALLELISM: "false" },
      },
    );
    let out = "";
    p.stdout.setEncoding("utf8").on("data", (s) => (out += s));
    p.once("error", reject);
    p.stdin.on("error", reject);
    p.once("close", (code) => {
      try {
        if (code !== 0) throw Error("Matcher failed");
        resolve(JSON.parse(out));
      } catch (e) {
        reject(e);
      }
    });
    p.stdin.end(JSON.stringify([[...signals, ...targets], signals.length]));
  });
}
