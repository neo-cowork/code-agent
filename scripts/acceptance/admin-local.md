# 在本地 Dev 包回归管理员权限

用一个全新、未关联云项目的 Supabase CLI 目录。只允许 127.0.0.1 的默认端口。用独立 Docker 环境，确保测试端口不对外开放。工作树和包来自同一提交，先选空闲的 Dev 槽。以下以槽 6 为例。

```sh
set -eu
repo="$(git rev-parse --show-toplevel)"
root="$(mktemp -d)"
cd "$root"
supabase init
supabase start -x realtime,storage-api,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor
cp -R "$repo/supabase/migrations" supabase/
supabase migration up --local
check="$repo/scripts/acceptance/admin-local.py"
python3 -I "$check" setup
(cd "$repo" && bash scripts/run-dev-slot.sh 6 --isolated-home="$root/neo-admin-test")
# 等 Dev 窗口就绪
python3 -I "$check" packaged --slot 6
```

脚本只将本地地址和公开客户端密钥交给 Dev 包。服务端密钥只在构造测试数据和模拟撤权时使用。临时目录中的账号文件含随机测试密码，禁止上传。每次运行在隔离库生成全新测试邀请码，不用于对外交付。UTC 跨日后重建测试环境。

真实界面验收按下面顺序操作。每次切换后看 Dev 设置页，截图只取本槽窗口。管理员组在导航顶部。用量数据应为今日 7 次、0.0370 美元，13 天前 20 次，14 天前记录不可见。切回普通用户后，管理员组和卡片均应消失。

```sh
python3 -I "$check" packaged --slot 6 --inspect admin
python3 -I "$check" packaged --slot 6 --inspect member
python3 -I "$check" packaged --slot 6
```

最后一条重验权限并登出。正常退出测试包，再从这个临时目录执行 supabase stop。不要把夹具金额当成真实账单。线上数据、真实邮件交付和充值场景须分别验收。
