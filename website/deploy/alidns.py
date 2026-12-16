#!/usr/bin/env python3
"""官网的阿里云解析记录（#187）。由 website/deploy/deploy.sh dns 调用，不单独跑。

    alidns.py list            列出 sophiakit.com 的全部记录
    alidns.py apply <IP>      加上官网的三条记录（已有且一样的跳过）
    alidns.py remove <IP>     删掉这三条（撤回切换；只删值完全对得上的）

AccessKey 从环境变量 ALIYUN_DNS_ACCESS_KEY_ID / ALIYUN_DNS_ACCESS_KEY_SECRET 读，不打印。
同主机记录、同线路已经有别的记录（类型或值不同）时停下报出来，不覆盖：那多半是别人加的，要人看过再说。
只用标准库，签名按 RPC 风格 v1（HMAC-SHA1）。
"""
import base64
import hashlib
import hmac
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

DOMAIN = "sophiakit.com"
PAGES_TARGET = "sophiakit.pages.dev"
TTL = 600


def records(ip):
    """官网要的三条：(主机记录, 类型, 线路, 值)。默认线路给服务器，境外的 www 接 Cloudflare Pages"""
    return [
        ("www", "A", "default", ip),
        ("www", "CNAME", "oversea", PAGES_TARGET),
        ("@", "A", "default", ip),
    ]


def call(action, **params):
    key_id = os.environ["ALIYUN_DNS_ACCESS_KEY_ID"]
    secret = os.environ["ALIYUN_DNS_ACCESS_KEY_SECRET"]
    q = {
        "Format": "JSON",
        "Version": "2015-01-09",
        "AccessKeyId": key_id,
        "SignatureMethod": "HMAC-SHA1",
        "Timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "SignatureVersion": "1.0",
        "SignatureNonce": str(uuid.uuid4()),
        "Action": action,
        **{k: str(v) for k, v in params.items()},
    }

    def enc(s):
        return urllib.parse.quote(str(s), safe="~")

    canon = "&".join(f"{enc(k)}={enc(v)}" for k, v in sorted(q.items()))
    to_sign = "GET&%2F&" + enc(canon)
    sig = base64.b64encode(hmac.new((secret + "&").encode(), to_sign.encode(), hashlib.sha1).digest()).decode()
    url = f"https://alidns.aliyuncs.com/?{canon}&Signature={enc(sig)}"
    try:
        with urllib.request.urlopen(url, timeout=20) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        body = json.load(e)
        sys.exit(f"alidns {action}: {body.get('Code')} {body.get('Message')}")


def existing():
    out = call("DescribeDomainRecords", DomainName=DOMAIN, PageSize=500)
    return out["DomainRecords"]["Record"]


def show(rs):
    for r in sorted(rs, key=lambda r: (r["RR"], r["Type"], r["Line"])):
        print(f'{r["RR"]:<20} {r["Type"]:<6} {r["Line"]:<8} {r["Value"]:<28} TTL {r["TTL"]:<5} {r["Status"]}')


def apply(ip):
    have = existing()
    for rr, typ, line, value in records(ip):
        same_slot = [r for r in have if r["RR"] == rr and r["Line"] == line]
        if any(r["Type"] == typ and r["Value"] == value for r in same_slot):
            print(f"已有 {rr} {typ} {line} {value}，跳过")
            continue
        if same_slot:
            show(same_slot)
            sys.exit(f"{rr} 在线路 {line} 上已有上面的记录，和要加的 {typ} {value} 不一样；人看过再处理，没动")
        call("AddDomainRecord", DomainName=DOMAIN, RR=rr, Type=typ, Line=line, Value=value, TTL=TTL)
        print(f"加上 {rr} {typ} {line} {value} TTL {TTL}")


def remove(ip):
    want = set(records(ip))
    for r in existing():
        if (r["RR"], r["Type"], r["Line"], r["Value"]) in want:
            call("DeleteDomainRecord", RecordId=r["RecordId"])
            print(f'删掉 {r["RR"]} {r["Type"]} {r["Line"]} {r["Value"]}')


def main(argv):
    if len(argv) >= 2 and argv[1] == "list":
        show(existing())
    elif len(argv) == 3 and argv[1] in ("apply", "remove"):
        (apply if argv[1] == "apply" else remove)(argv[2])
        print("—— 现在的记录 ——")
        show(existing())
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main(sys.argv)
