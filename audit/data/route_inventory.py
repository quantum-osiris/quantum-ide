import re, sys, os, json
root = sys.argv[1]
rows = []
for dp, dn, fn in os.walk(os.path.join(root, "app/api")):
    for f in fn:
        if f != "route.ts": continue
        p = os.path.join(dp, f); s = open(p).read()
        rel = os.path.relpath(p, root)
        methods = re.findall(r"export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE)", s)
        auth = bool(re.search(r"auth\.getUser|getClaims|workspaceClientForRequest|requireUser|requireAuth|requireSession|authenticate|verifyApproval|resolveUser|getAuthenticatedUser|currentUser", s))
        secret_auth = bool(re.search(r"timingSafeEqual|WEBHOOK_SECRET|x-hub-signature|CRON_SECRET|stripe-signature", s, re.I))
        svc = bool(re.search(r"SERVICE_ROLE|SUPABASE_SECRET|sb_secret", s))
        spawn = bool(re.search(r"child_process|spawn\(|execFile|exec\(", s))
        ext = sorted(set(re.findall(r"https://([a-z0-9.\-]+)", s)))[:5]
        imports = re.findall(r'from\s+"(@/lib/[^"]+)"', s)
        rows.append(dict(route=rel.replace("app/api/","").replace("/route.ts",""), methods=methods, auth_in_file=auth, secret_auth=secret_auth, service_role=svc, spawn=spawn, hosts=ext, lines=s.count("\n"), imports=imports))
rows.sort(key=lambda r: r["route"])
json.dump(rows, open(sys.argv[2],"w"), indent=1)
for r in rows:
    print(f'{r["route"]:45} {",".join(r["methods"]):14} auth={int(r["auth_in_file"])} sec={int(r["secret_auth"])} svc={int(r["service_role"])} spawn={int(r["spawn"])} L={r["lines"]}')
