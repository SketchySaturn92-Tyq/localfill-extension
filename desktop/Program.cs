using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

namespace LocalFillDesktop
{
    static class NativeMethods
    {
        public const int WM_HOTKEY = 0x0312;
        public const uint MOD_ALT = 0x0001;
        public const uint MOD_CONTROL = 0x0002;
        public const uint MOD_SHIFT = 0x0004;
        public const uint MOD_NOREPEAT = 0x4000;

        [DllImport("user32.dll")]
        public static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

        [DllImport("user32.dll")]
        public static extern bool UnregisterHotKey(IntPtr hWnd, int id);

        [DllImport("user32.dll")]
        public static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        public static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool SetProcessDPIAware();
    }

    public class VaultItem
    {
        public string id { get; set; }
        public string category { get; set; } // account, phone, email, password, custom
        public string label { get; set; }
        public string value { get; set; }
        public string username { get; set; }
        public string password { get; set; }
        public string domain { get; set; }
        public string notes { get; set; }
        public long createdAt { get; set; }
        public long updatedAt { get; set; }
    }

    public class VaultData
    {
        public int version { get; set; }
        public long updatedAt { get; set; }
        public List<VaultItem> items { get; set; }
    }

    public class EncryptedEnvelope
    {
        public int version { get; set; }
        public string kdf { get; set; }
        public int iterations { get; set; }
        public string salt { get; set; }
        public string iv { get; set; }
        public string ciphertext { get; set; }
        public string hmac { get; set; }
    }

    static class CryptoService
    {
        private const int Iterations = 120000;
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };

        public static byte[] RandomBytes(int count)
        {
            var buf = new byte[count];
            using (var rng = new RNGCryptoServiceProvider())
            {
                rng.GetBytes(buf);
            }
            return buf;
        }

        private static void DeriveKeys(string masterPassword, byte[] salt, int iterations, out byte[] encKey, out byte[] macKey)
        {
            using (var kdf = new Rfc2898DeriveBytes(masterPassword, salt, iterations, HashAlgorithmName.SHA256))
            {
                byte[] combined = kdf.GetBytes(64);
                encKey = new byte[32];
                macKey = new byte[32];
                Buffer.BlockCopy(combined, 0, encKey, 0, 32);
                Buffer.BlockCopy(combined, 32, macKey, 0, 32);
            }
        }

        private static byte[] ComputeMac(byte[] macKey, byte[] iv, byte[] cipher)
        {
            using (var hmac = new HMACSHA256(macKey))
            {
                byte[] data = new byte[iv.Length + cipher.Length];
                Buffer.BlockCopy(iv, 0, data, 0, iv.Length);
                Buffer.BlockCopy(cipher, 0, data, iv.Length, cipher.Length);
                return hmac.ComputeHash(data);
            }
        }

        private static bool FixedTimeEquals(byte[] a, byte[] b)
        {
            if (a == null || b == null || a.Length != b.Length) return false;
            int diff = 0;
            for (int i = 0; i < a.Length; i++) diff |= a[i] ^ b[i];
            return diff == 0;
        }

        public static string EncryptVault(VaultData vault, string masterPassword)
        {
            byte[] salt = RandomBytes(16);
            byte[] iv = RandomBytes(16);
            byte[] encKey, macKey;
            DeriveKeys(masterPassword, salt, Iterations, out encKey, out macKey);

            byte[] plain = Encoding.UTF8.GetBytes(Json.Serialize(vault));
            byte[] cipher;
            using (var aes = new AesCryptoServiceProvider())
            {
                aes.KeySize = 256;
                aes.Mode = CipherMode.CBC;
                aes.Padding = PaddingMode.PKCS7;
                aes.Key = encKey;
                aes.IV = iv;
                using (var enc = aes.CreateEncryptor())
                {
                    cipher = enc.TransformFinalBlock(plain, 0, plain.Length);
                }
            }

            byte[] mac = ComputeMac(macKey, iv, cipher);
            var env = new EncryptedEnvelope
            {
                version = 1,
                kdf = "PBKDF2-SHA256",
                iterations = Iterations,
                salt = Convert.ToBase64String(salt),
                iv = Convert.ToBase64String(iv),
                ciphertext = Convert.ToBase64String(cipher),
                hmac = Convert.ToBase64String(mac)
            };
            return Json.Serialize(env);
        }

        public static VaultData DecryptVault(string rawJson, string masterPassword)
        {
            var env = Json.Deserialize<EncryptedEnvelope>(rawJson);
            if (env == null || string.IsNullOrEmpty(env.salt) || string.IsNullOrEmpty(env.iv) || string.IsNullOrEmpty(env.ciphertext))
                throw new InvalidOperationException("INVALID_FORMAT");

            byte[] salt = Convert.FromBase64String(env.salt);
            byte[] iv = Convert.FromBase64String(env.iv);
            byte[] cipher = Convert.FromBase64String(env.ciphertext);
            byte[] expectedMac = Convert.FromBase64String(env.hmac ?? "");
            int iters = env.iterations > 0 ? env.iterations : Iterations;

            byte[] encKey, macKey;
            DeriveKeys(masterPassword, salt, iters, out encKey, out macKey);

            byte[] actualMac = ComputeMac(macKey, iv, cipher);
            if (!FixedTimeEquals(actualMac, expectedMac))
                throw new CryptographicException("INVALID_PASSWORD");

            byte[] plain;
            using (var aes = new AesCryptoServiceProvider())
            {
                aes.KeySize = 256;
                aes.Mode = CipherMode.CBC;
                aes.Padding = PaddingMode.PKCS7;
                aes.Key = encKey;
                aes.IV = iv;
                using (var dec = aes.CreateDecryptor())
                {
                    plain = dec.TransformFinalBlock(cipher, 0, cipher.Length);
                }
            }

            var vault = Json.Deserialize<VaultData>(Encoding.UTF8.GetString(plain));
            if (vault.items == null) vault.items = new List<VaultItem>();
            return vault;
        }

        public static string GenerateStrongPassword(int length = 16)
        {
            const string upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
            const string lower = "abcdefghijkmnopqrstuvwxyz";
            const string digits = "23456789";
            const string symbols = "!@#$%^&*_-+=?";
            string all = upper + lower + digits + symbols;

            var chars = new char[length];
            chars[0] = upper[NextInt(upper.Length)];
            chars[1] = lower[NextInt(lower.Length)];
            chars[2] = digits[NextInt(digits.Length)];
            chars[3] = symbols[NextInt(symbols.Length)];
            for (int i = 4; i < length; i++)
            {
                chars[i] = all[NextInt(all.Length)];
            }
            for (int i = chars.Length - 1; i > 0; i--)
            {
                int j = NextInt(i + 1);
                char tmp = chars[i];
                chars[i] = chars[j];
                chars[j] = tmp;
            }
            return new string(chars);
        }

        private static int NextInt(int max)
        {
            uint limit = uint.MaxValue - (uint.MaxValue % (uint)max);
            byte[] buf = new byte[4];
            using (var rng = new RNGCryptoServiceProvider())
            {
                while (true)
                {
                    rng.GetBytes(buf);
                    uint val = BitConverter.ToUInt32(buf, 0);
                    if (val < limit) return (int)(val % (uint)max);
                }
            }
        }
    }

    static class Theme
    {
        public static readonly Font UIFont = new Font("Microsoft YaHei UI", 9.5f);
        public static readonly Font BoldFont = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Bold);
        public static readonly Font TitleFont = new Font("Microsoft YaHei UI", 11.5f, FontStyle.Bold);
        public static readonly Color Primary = Color.FromArgb(79, 70, 229);
        public static readonly Color Bg = Color.FromArgb(248, 250, 252);
        public static readonly Color Text = Color.FromArgb(15, 23, 42);
        public static readonly Color Muted = Color.FromArgb(100, 116, 139);

        public static Icon CreateAppIcon()
        {
            try
            {
                var assoc = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
                if (assoc != null) return assoc;
            }
            catch { }

            using (var bmp = new Bitmap(32, 32))
            using (var g = Graphics.FromImage(bmp))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.Clear(Color.Transparent);

                // Pure gold lightning bolt
                var bolt = new Point[]
                {
                    new Point(18, 2),
                    new Point(8, 17),
                    new Point(15, 17),
                    new Point(12, 30),
                    new Point(24, 14),
                    new Point(17, 14)
                };
                using (var boltBrush = new SolidBrush(Color.FromArgb(250, 204, 21)))
                {
                    g.FillPolygon(boltBrush, bolt);
                }
                return Icon.FromHandle(bmp.GetHicon());
            }
        }

        private static GraphicsPath RoundedRect(Rectangle bounds, int radius)
        {
            int d = radius * 2;
            var path = new GraphicsPath();
            path.AddArc(bounds.X, bounds.Y, d, d, 180, 90);
            path.AddArc(bounds.Right - d, bounds.Y, d, d, 270, 90);
            path.AddArc(bounds.Right - d, bounds.Bottom - d, d, d, 0, 90);
            path.AddArc(bounds.X, bounds.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }
    }

    class PasswordPromptDialog : Form
    {
        private readonly TextBox txtPwd;
        private readonly TextBox txtConfirm;
        private readonly Label lblError;
        public string Password { get; private set; }

        public PasswordPromptDialog(bool isSetup)
        {
            Text = isSetup ? "LocalFill - 初始化本地加密保险库" : "LocalFill - 解锁保险库";
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Theme.Bg;
            Font = Theme.UIFont;
            ClientSize = new Size(370, isSetup ? 245 : 185);
            TopMost = true;

            var lblTitle = new Label
            {
                Text = isSetup ? "欢迎使用 LocalFill 桌面快填" : "🔒 保险库已锁定，请输入主密码",
                Font = Theme.TitleFont,
                ForeColor = Theme.Text,
                Location = new Point(20, 16),
                AutoSize = true
            };

            var lblDesc = new Label
            {
                Text = isSetup ? "数据仅保存在本机并采用 PBKDF2 + AES-256 加密" : "解锁后可在任意软件中使用 Ctrl+Alt+F 快捷填充",
                ForeColor = Theme.Muted,
                Location = new Point(20, 44),
                AutoSize = true
            };

            txtPwd = new TextBox
            {
                Location = new Point(20, 74),
                Width = 330,
                UseSystemPasswordChar = true
            };

            int y = 108;
            if (isSetup)
            {
                var lblConfirm = new Label { Text = "确认主密码：", Location = new Point(20, y), AutoSize = true };
                Controls.Add(lblConfirm);
                txtConfirm = new TextBox
                {
                    Location = new Point(20, y + 22),
                    Width = 330,
                    UseSystemPasswordChar = true
                };
                Controls.Add(txtConfirm);
                y += 58;
            }

            lblError = new Label
            {
                ForeColor = Color.FromArgb(220, 38, 38),
                Location = new Point(20, y),
                Size = new Size(330, 20)
            };

            var btnOk = new Button
            {
                Text = isSetup ? "创建本地保险库" : "解锁",
                BackColor = Theme.Primary,
                ForeColor = Color.White,
                FlatStyle = FlatStyle.Flat,
                Location = new Point(230, y + 26),
                Size = new Size(120, 34)
            };
            btnOk.FlatAppearance.BorderSize = 0;

            var btnCancel = new Button
            {
                Text = "取消",
                Location = new Point(140, y + 26),
                Size = new Size(80, 34),
                DialogResult = DialogResult.Cancel
            };

            btnOk.Click += (s, e) =>
            {
                if (string.IsNullOrEmpty(txtPwd.Text) || txtPwd.Text.Length < 4)
                {
                    lblError.Text = "主密码至少需要 4 位字符";
                    return;
                }
                if (isSetup && txtPwd.Text != txtConfirm.Text)
                {
                    lblError.Text = "两次输入的主密码不一致";
                    return;
                }
                Password = txtPwd.Text;
                DialogResult = DialogResult.OK;
                Close();
            };

            Controls.AddRange(new Control[] { lblTitle, lblDesc, txtPwd, lblError, btnOk, btnCancel });
            AcceptButton = btnOk;
            CancelButton = btnCancel;
        }
    }

    class ItemEditorDialog : Form
    {
        private readonly ComboBox cmbCat;
        private readonly TextBox txtLabel;
        private readonly TextBox txtValue;
        private readonly TextBox txtUser;
        private readonly TextBox txtPass;
        private readonly Panel pnlSingle;
        private readonly Panel pnlAccount;
        public VaultItem ResultItem { get; private set; }

        public ItemEditorDialog(VaultItem existing = null, string defaultCategory = "phone", List<VaultItem> existingItems = null)
        {
            Text = existing == null ? "新增预设信息" : "编辑预设信息";
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Theme.Bg;
            Font = Theme.UIFont;
            ClientSize = new Size(390, 320);
            TopMost = true;

            var lblCat = new Label { Text = "类型", Location = new Point(20, 16), AutoSize = true };
            cmbCat = new ComboBox
            {
                Location = new Point(20, 38),
                Width = 350,
                DropDownStyle = ComboBoxStyle.DropDownList
            };
            cmbCat.Items.AddRange(new object[]
            {
                "📱 手机号",
                "📧 常用邮箱",
                "🔐 账号套装（账号 + 密码）",
                "🔑 常用密码",
                "📝 自定义文本"
            });

            var lblName = new Label { Text = "名称标签（可选）", Location = new Point(20, 72), AutoSize = true };
            txtLabel = new TextBox { Location = new Point(20, 94), Width = 350 };

            pnlSingle = new Panel { Location = new Point(20, 128), Size = new Size(350, 70) };
            var lblVal = new Label { Text = "内容值", Location = new Point(0, 0), AutoSize = true };
            txtValue = new TextBox { Location = new Point(0, 22), Width = 268 };
            var btnGenSingle = new Button { Text = "随机生成", Location = new Point(274, 21), Size = new Size(76, 26) };
            btnGenSingle.Click += (s, e) => txtValue.Text = CryptoService.GenerateStrongPassword(16);
            pnlSingle.Controls.AddRange(new Control[] { lblVal, txtValue, btnGenSingle });

            pnlAccount = new Panel { Location = new Point(20, 128), Size = new Size(350, 120), Visible = false };
            var lblU = new Label { Text = "账号 / 邮箱 / 手机号", Location = new Point(0, 0), AutoSize = true };
            txtUser = new TextBox { Location = new Point(0, 22), Width = 350 };
            var lblP = new Label { Text = "密码", Location = new Point(0, 56), AutoSize = true };
            txtPass = new TextBox { Location = new Point(0, 78), Width = 268 };
            var btnGenAcc = new Button { Text = "随机生成", Location = new Point(274, 77), Size = new Size(76, 26) };
            btnGenAcc.Click += (s, e) => txtPass.Text = CryptoService.GenerateStrongPassword(16);
            pnlAccount.Controls.AddRange(new Control[] { lblU, txtUser, lblP, txtPass, btnGenAcc });

            cmbCat.SelectedIndexChanged += (s, e) =>
            {
                bool isAccount = cmbCat.SelectedIndex == 2;
                bool isPassword = cmbCat.SelectedIndex == 3;
                lblName.Visible = !isPassword;
                txtLabel.Visible = !isPassword;
                pnlAccount.Visible = isAccount;
                pnlSingle.Visible = !isAccount;
                pnlSingle.Top = isPassword ? 74 : 128;
                lblVal.Text = isPassword ? "密码内容" : "内容值";
                btnGenSingle.Visible = isPassword;
            };

            var btnSave = new Button
            {
                Text = "加密保存",
                BackColor = Theme.Primary,
                ForeColor = Color.White,
                FlatStyle = FlatStyle.Flat,
                Location = new Point(270, 268),
                Size = new Size(100, 34)
            };
            btnSave.FlatAppearance.BorderSize = 0;
            var btnCancel = new Button { Text = "取消", Location = new Point(180, 268), Size = new Size(80, 34), DialogResult = DialogResult.Cancel };

            string initialCat = existing != null ? existing.category : defaultCategory;
            if (existing != null)
            {
                txtLabel.Text = existing.label;
                txtValue.Text = existing.value;
                txtUser.Text = existing.username;
                txtPass.Text = existing.password;
            }
            switch (initialCat)
            {
                case "phone": cmbCat.SelectedIndex = 0; break;
                case "email": cmbCat.SelectedIndex = 1; break;
                case "account": cmbCat.SelectedIndex = 2; break;
                case "password": cmbCat.SelectedIndex = 3; break;
                default: cmbCat.SelectedIndex = 4; break;
            }

            btnSave.Click += (s, e) =>
            {
                string[] map = { "phone", "email", "account", "password", "custom" };
                string cat = map[cmbCat.SelectedIndex];
                if (cat == "account")
                {
                    if (string.IsNullOrEmpty(txtUser.Text) && string.IsNullOrEmpty(txtPass.Text))
                    {
                        MessageBox.Show("请至少填写账号或密码", "提示", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                        return;
                    }
                }
                else if (string.IsNullOrEmpty(txtValue.Text))
                {
                    MessageBox.Show("请填写内容值", "提示", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    return;
                }

                string label = cat == "password" ? "" : txtLabel.Text.Trim();
                if (cat != "password" && string.IsNullOrEmpty(label))
                {
                    label = cat == "account"
                        ? (!string.IsNullOrEmpty(txtUser.Text.Trim()) ? txtUser.Text.Trim() : "账号套装")
                        : txtValue.Text.Trim();
                }

                string valTrim = cat == "account" ? "" : (cat == "password" ? txtValue.Text : txtValue.Text.Trim());
                string userTrim = cat == "account" ? txtUser.Text.Trim() : "";
                string passVal = cat == "account" ? txtPass.Text : "";
                string currentId = existing != null ? existing.id : null;

                if (existingItems != null)
                {
                    foreach (var item in existingItems)
                    {
                        if (!string.IsNullOrEmpty(currentId) && item.id == currentId) continue;
                        if (item.category != cat) continue;
                        bool isDup = cat == "account"
                            ? ((item.username ?? "") == userTrim && (item.password ?? "") == passVal)
                            : ((item.value ?? "") == valTrim);
                        if (isDup)
                        {
                            MessageBox.Show("该内容已经被存入，无需重复添加！", "重复提醒", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                            return;
                        }
                    }
                }

                ResultItem = new VaultItem
                {
                    id = existing != null ? existing.id : Guid.NewGuid().ToString("N"),
                    category = cat,
                    label = label,
                    value = cat == "account" ? "" : txtValue.Text.Trim(),
                    username = cat == "account" ? txtUser.Text.Trim() : "",
                    password = cat == "account" ? txtPass.Text : "",
                    updatedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
                };
                DialogResult = DialogResult.OK;
                Close();
            };

            Controls.AddRange(new Control[] { lblCat, cmbCat, lblName, txtLabel, pnlSingle, pnlAccount, btnSave, btnCancel });
            AcceptButton = btnSave;
            CancelButton = btnCancel;
        }
    }

    class QuickPickerForm : Form
    {
        private readonly TextBox txtSearch;
        private readonly ListBox lstItems;
        private readonly List<VaultItem> allItems;
        private List<VaultItem> filtered = new List<VaultItem>();
        private string activeCategory = "all";
        public VaultItem SelectedItem { get; private set; }
        public string FillMode { get; private set; } // "auto", "username", "password", "copy"

        public QuickPickerForm(List<VaultItem> items)
        {
            allItems = items ?? new List<VaultItem>();
            Text = "LocalFill 快捷填充";
            FormBorderStyle = FormBorderStyle.FixedToolWindow;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.White;
            Font = Theme.UIFont;
            ClientSize = new Size(410, 375);
            TopMost = true;
            ShowInTaskbar = false;

            var lbl = new Label
            {
                Text = "⚡ 选择要填入当前输入框的信息（Enter 直接填入，Esc 取消）",
                Font = new Font("Microsoft YaHei UI", 8.5f, FontStyle.Bold),
                ForeColor = Theme.Primary,
                Location = new Point(12, 10),
                AutoSize = true
            };

            txtSearch = new TextBox { Location = new Point(12, 34), Width = 386 };

            var tabPanel = new FlowLayoutPanel
            {
                Location = new Point(12, 64),
                Size = new Size(386, 30),
                WrapContents = false
            };

            lstItems = new ListBox
            {
                Location = new Point(12, 98),
                Size = new Size(386, 218),
                IntegralHeight = false,
                Font = Theme.UIFont
            };

            var btnFill = new Button
            {
                Text = "填入 (Enter)",
                BackColor = Theme.Primary,
                ForeColor = Color.White,
                FlatStyle = FlatStyle.Flat,
                Location = new Point(288, 328),
                Size = new Size(110, 34)
            };
            btnFill.FlatAppearance.BorderSize = 0;

            var btnCopy = new Button
            {
                Text = "仅复制",
                Location = new Point(200, 328),
                Size = new Size(80, 34)
            };

            var btnUserOnly = new Button
            {
                Text = "仅填账号",
                Location = new Point(12, 328),
                Size = new Size(76, 34),
                Visible = false
            };

            var btnPassOnly = new Button
            {
                Text = "仅填密码",
                Location = new Point(92, 328),
                Size = new Size(76, 34),
                Visible = false
            };

            Action updateButtons = () =>
            {
                int idx = lstItems.SelectedIndex;
                bool isAccount = idx >= 0 && idx < filtered.Count && filtered[idx].category == "account";
                btnUserOnly.Visible = isAccount;
                btnPassOnly.Visible = isAccount;
            };

            Action refreshList = () =>
            {
                string q = txtSearch.Text.Trim().ToLowerInvariant();
                filtered = new List<VaultItem>();
                lstItems.Items.Clear();
                foreach (var item in allItems)
                {
                    if (activeCategory != "all" && item.category != activeCategory) continue;
                    string hay = (item.label + " " + item.username + " " + item.value).ToLowerInvariant();
                    if (string.IsNullOrEmpty(q) || hay.Contains(q))
                    {
                        filtered.Add(item);
                        lstItems.Items.Add(FormatRow(item));
                    }
                }
                if (lstItems.Items.Count > 0) lstItems.SelectedIndex = 0;
                updateButtons();
            };

            var catDefs = new[]
            {
                new[] { "all", "全部" },
                new[] { "phone", "📱手机" },
                new[] { "email", "📧邮箱" },
                new[] { "password", "🔑密码" },
                new[] { "account", "🔐账号" },
                new[] { "custom", "📝其他" }
            };
            var tabButtons = new List<Button>();
            foreach (var def in catDefs)
            {
                string catKey = def[0];
                var tabBtn = new Button
                {
                    Text = def[1],
                    AutoSize = true,
                    Height = 24,
                    Margin = new Padding(0, 0, 4, 0),
                    FlatStyle = FlatStyle.Flat,
                    Font = new Font("Microsoft YaHei UI", 8f),
                    BackColor = catKey == "all" ? Theme.Primary : Color.FromArgb(241, 245, 249),
                    ForeColor = catKey == "all" ? Color.White : Theme.Text
                };
                tabBtn.FlatAppearance.BorderSize = 0;
                tabBtn.Tag = catKey;
                tabBtn.Click += (s, e) =>
                {
                    activeCategory = catKey;
                    foreach (var b in tabButtons)
                    {
                        bool sel = (string)b.Tag == activeCategory;
                        b.BackColor = sel ? Theme.Primary : Color.FromArgb(241, 245, 249);
                        b.ForeColor = sel ? Color.White : Theme.Text;
                    }
                    refreshList();
                };
                tabButtons.Add(tabBtn);
                tabPanel.Controls.Add(tabBtn);
            }

            Action<string> submit = (mode) =>
            {
                if (lstItems.SelectedIndex < 0 || lstItems.SelectedIndex >= filtered.Count) return;
                SelectedItem = filtered[lstItems.SelectedIndex];
                FillMode = mode;
                DialogResult = DialogResult.OK;
                Close();
            };

            txtSearch.TextChanged += (s, e) => refreshList();
            txtSearch.KeyDown += (s, e) =>
            {
                if (e.KeyCode == Keys.Down && lstItems.Items.Count > 0)
                {
                    lstItems.SelectedIndex = Math.Min(lstItems.Items.Count - 1, lstItems.SelectedIndex + 1);
                    e.Handled = true;
                }
                else if (e.KeyCode == Keys.Up && lstItems.Items.Count > 0)
                {
                    lstItems.SelectedIndex = Math.Max(0, lstItems.SelectedIndex - 1);
                    e.Handled = true;
                }
                else if (e.KeyCode == Keys.Enter)
                {
                    submit("auto");
                    e.Handled = true;
                }
            };
            lstItems.SelectedIndexChanged += (s, e) => updateButtons();
            lstItems.DoubleClick += (s, e) => submit("auto");
            lstItems.KeyDown += (s, e) => { if (e.KeyCode == Keys.Enter) submit("auto"); };

            btnFill.Click += (s, e) => submit("auto");
            btnCopy.Click += (s, e) => submit("copy");
            btnUserOnly.Click += (s, e) => submit("username");
            btnPassOnly.Click += (s, e) => submit("password");

            Controls.AddRange(new Control[] { lbl, txtSearch, tabPanel, lstItems, btnUserOnly, btnPassOnly, btnCopy, btnFill });
            CancelButton = new Button { DialogResult = DialogResult.Cancel };
            refreshList();
        }

        private static string FormatRow(VaultItem item)
        {
            if (item.category == "password")
            {
                return "🔑 " + item.value;
            }
            if (item.category == "account")
            {
                string title = string.IsNullOrEmpty(item.label) ? item.username : item.label;
                return string.Format("🔐 {0}   ({1} · {2})", title, item.username, item.password);
            }
            string icon = item.category == "phone" ? "📱" :
                          item.category == "email" ? "📧" : "📝";
            if (string.IsNullOrEmpty(item.label) || item.label == item.value)
            {
                return string.Format("{0} {1}", icon, item.value);
            }
            return string.Format("{0} {1}   ({2})", icon, item.label, item.value);
        }
    }

    class MainForm : Form
    {
        private const int HOTKEY_ID = 1001;
        private readonly string vaultFilePath;
        private readonly NotifyIcon trayIcon;
        private readonly EventWaitHandle wakeupEvent;
        private readonly FileSystemWatcher vaultWatcher;
        private readonly System.Windows.Forms.Timer autoLockTimer;
        private VaultData unlockedVault;
        private string currentMasterPassword;
        private DateTime lastActivityUtc = DateTime.UtcNow;
        private string activeHotkeyText;
        private volatile bool exiting;

        private readonly Panel pnlAuth;
        private readonly Label lblAuthTitle;
        private readonly Label lblAuthDesc;
        private readonly TextBox txtAuthPwd;
        private readonly Label lblAuthConfirm;
        private readonly TextBox txtAuthConfirm;
        private readonly Label lblAuthError;
        private readonly Button btnAuthSubmit;

        private readonly Panel pnlVault;
        private readonly ListBox lstItems;
        private string activeCategory = "all";
        private List<VaultItem> visibleItems = new List<VaultItem>();

        public MainForm(EventWaitHandle wakeupEvent)
        {
            this.wakeupEvent = wakeupEvent;
            string dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "LocalFill");
            Directory.CreateDirectory(dir);
            vaultFilePath = Path.Combine(dir, "vault.enc.json");

            Text = "LocalFill 本地快填";
            ClientSize = new Size(480, 410);
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Theme.Bg;
            Font = Theme.UIFont;
            Icon = Theme.CreateAppIcon();
            ShowInTaskbar = true;

            // Force handle creation immediately so RegisterHotKey & BeginInvoke always work
            IntPtr _ = this.Handle;
            RegisterGlobalHotkey();

            // Auth Panel (Setup / Unlock)
            pnlAuth = new Panel { Dock = DockStyle.Fill, Padding = new Padding(28), Visible = false };
            lblAuthTitle = new Label { Font = Theme.TitleFont, ForeColor = Theme.Text, Location = new Point(32, 32), AutoSize = true };
            lblAuthDesc = new Label { ForeColor = Theme.Muted, Location = new Point(32, 62), Size = new Size(416, 36) };
            var lblPwd = new Label { Text = "主密码（至少 4 位）：", Location = new Point(32, 108), AutoSize = true };
            txtAuthPwd = new TextBox { Location = new Point(32, 132), Width = 416, UseSystemPasswordChar = true };
            lblAuthConfirm = new Label { Text = "确认主密码：", Location = new Point(32, 170), AutoSize = true };
            txtAuthConfirm = new TextBox { Location = new Point(32, 194), Width = 416, UseSystemPasswordChar = true };
            lblAuthError = new Label { ForeColor = Color.FromArgb(220, 38, 38), Location = new Point(32, 232), Size = new Size(416, 22) };
            btnAuthSubmit = new Button
            {
                BackColor = Theme.Primary,
                ForeColor = Color.White,
                FlatStyle = FlatStyle.Flat,
                Location = new Point(32, 264),
                Size = new Size(416, 38)
            };
            btnAuthSubmit.FlatAppearance.BorderSize = 0;
            btnAuthSubmit.Click += OnAuthSubmit;
            txtAuthPwd.KeyDown += (s, e) => { if (e.KeyCode == Keys.Enter) { OnAuthSubmit(s, e); e.SuppressKeyPress = true; } };
            txtAuthConfirm.KeyDown += (s, e) => { if (e.KeyCode == Keys.Enter) { OnAuthSubmit(s, e); e.SuppressKeyPress = true; } };
            pnlAuth.Controls.AddRange(new Control[] { lblAuthTitle, lblAuthDesc, lblPwd, txtAuthPwd, lblAuthConfirm, txtAuthConfirm, lblAuthError, btnAuthSubmit });

            // Vault Panel
            pnlVault = new Panel { Dock = DockStyle.Fill, Visible = false };
            var lblHint = new Label
            {
                Text = string.Format("⚡ 全局快捷填充：{0}（在任意软件输入框按下即可呼出）", activeHotkeyText),
                ForeColor = Theme.Primary,
                Font = Theme.BoldFont,
                Location = new Point(16, 12),
                AutoSize = true
            };

            var mainTabsPanel = new FlowLayoutPanel
            {
                Location = new Point(16, 38),
                Size = new Size(448, 30),
                WrapContents = false
            };
            var mainCatDefs = new[]
            {
                new[] { "all", "全部" },
                new[] { "phone", "📱手机" },
                new[] { "email", "📧邮箱" },
                new[] { "password", "🔑密码" },
                new[] { "account", "🔐账号" },
                new[] { "custom", "📝其他" }
            };
            var mainTabBtns = new List<Button>();
            foreach (var def in mainCatDefs)
            {
                string catKey = def[0];
                var tb = new Button
                {
                    Text = def[1],
                    AutoSize = true,
                    Height = 25,
                    Margin = new Padding(0, 0, 5, 0),
                    FlatStyle = FlatStyle.Flat,
                    Font = new Font("Microsoft YaHei UI", 8.5f),
                    BackColor = catKey == "all" ? Theme.Primary : Color.FromArgb(241, 245, 249),
                    ForeColor = catKey == "all" ? Color.White : Theme.Text
                };
                tb.FlatAppearance.BorderSize = 0;
                tb.Tag = catKey;
                tb.Click += (s, e) =>
                {
                    activeCategory = catKey;
                    foreach (var b in mainTabBtns)
                    {
                        bool sel = (string)b.Tag == activeCategory;
                        b.BackColor = sel ? Theme.Primary : Color.FromArgb(241, 245, 249);
                        b.ForeColor = sel ? Color.White : Theme.Text;
                    }
                    RefreshList();
                };
                mainTabBtns.Add(tb);
                mainTabsPanel.Controls.Add(tb);
            }

            lstItems = new ListBox
            {
                Location = new Point(16, 72),
                Size = new Size(448, 270),
                IntegralHeight = false
            };

            var btnAdd = new Button
            {
                Text = "+ 新增预设",
                BackColor = Theme.Primary,
                ForeColor = Color.White,
                FlatStyle = FlatStyle.Flat,
                Location = new Point(16, 356),
                Size = new Size(94, 34)
            };
            btnAdd.FlatAppearance.BorderSize = 0;
            var btnEdit = new Button { Text = "编辑", Location = new Point(118, 356), Size = new Size(64, 34) };
            var btnDelete = new Button { Text = "删除", Location = new Point(190, 356), Size = new Size(64, 34) };
            var btnLock = new Button { Text = "🔒 锁定", Location = new Point(262, 356), Size = new Size(76, 34) };
            var btnHide = new Button { Text = "隐藏到托盘", Location = new Point(364, 356), Size = new Size(100, 34) };

            btnAdd.Click += (s, e) =>
            {
                string defCat = activeCategory != "all" ? activeCategory : "phone";
                using (var dlg = new ItemEditorDialog(null, defCat, unlockedVault.items))
                {
                    if (dlg.ShowDialog(this) == DialogResult.OK)
                    {
                        unlockedVault.items.Insert(0, dlg.ResultItem);
                        SaveVault(unlockedVault);
                        RefreshList();
                    }
                }
            };
            btnEdit.Click += (s, e) =>
            {
                int idx = lstItems.SelectedIndex;
                if (idx < 0 || idx >= visibleItems.Count) return;
                var target = visibleItems[idx];
                int realIdx = unlockedVault.items.IndexOf(target);
                if (realIdx < 0) return;
                using (var dlg = new ItemEditorDialog(target, target.category, unlockedVault.items))
                {
                    if (dlg.ShowDialog(this) == DialogResult.OK)
                    {
                        unlockedVault.items[realIdx] = dlg.ResultItem;
                        SaveVault(unlockedVault);
                        RefreshList();
                    }
                }
            };
            btnDelete.Click += (s, e) =>
            {
                int idx = lstItems.SelectedIndex;
                if (idx < 0 || idx >= visibleItems.Count) return;
                unlockedVault.items.Remove(visibleItems[idx]);
                SaveVault(unlockedVault);
                RefreshList();
            };
            btnLock.Click += (s, e) => LockVault();
            btnHide.Click += (s, e) => HideToTray();

            pnlVault.Controls.AddRange(new Control[] { lblHint, mainTabsPanel, lstItems, btnAdd, btnEdit, btnDelete, btnLock, btnHide });
            Controls.Add(pnlAuth);
            Controls.Add(pnlVault);

            trayIcon = new NotifyIcon
            {
                Icon = Theme.CreateAppIcon(),
                Text = "LocalFill 本地快填 (" + activeHotkeyText + ")",
                Visible = true
            };
            trayIcon.DoubleClick += (s, e) => ShowAndActivate();

            autoLockTimer = new System.Windows.Forms.Timer { Interval = 30000 };
            autoLockTimer.Tick += (s, e) =>
            {
                if (unlockedVault != null && (DateTime.UtcNow - lastActivityUtc).TotalMinutes >= 15)
                {
                    LockVault();
                }
            };
            autoLockTimer.Start();

            FormClosing += (s, e) =>
            {
                if (!exiting && e.CloseReason == CloseReason.UserClosing)
                {
                    e.Cancel = true;
                    HideToTray();
                }
            };

            var wakeThread = new Thread(() =>
            {
                while (!exiting)
                {
                    if (this.wakeupEvent.WaitOne(1000) && !exiting)
                    {
                        try { BeginInvoke((Action)(() => ShowAndActivate())); }
                        catch { }
                    }
                }
            }) { IsBackground = true };
            wakeThread.Start();

            RebuildTrayMenu();
            UpdateView();

            vaultWatcher = new FileSystemWatcher(dir, "vault.enc.json")
            {
                NotifyFilter = NotifyFilters.LastWrite | NotifyFilters.CreationTime,
                EnableRaisingEvents = true
            };
            vaultWatcher.Changed += (s, e) =>
            {
                if (unlockedVault == null || string.IsNullOrEmpty(currentMasterPassword)) return;
                try
                {
                    BeginInvoke((Action)(() =>
                    {
                        try
                        {
                            if (File.Exists(vaultFilePath) && !string.IsNullOrEmpty(currentMasterPassword))
                            {
                                string raw = File.ReadAllText(vaultFilePath, Encoding.UTF8);
                                unlockedVault = CryptoService.DecryptVault(raw, currentMasterPassword);
                                RefreshList();
                            }
                        }
                        catch { }
                    }));
                }
                catch { }
            };
        }

        private void RegisterGlobalHotkey()
        {
            if (NativeMethods.RegisterHotKey(Handle, HOTKEY_ID,
                NativeMethods.MOD_CONTROL | NativeMethods.MOD_ALT | NativeMethods.MOD_NOREPEAT, 0x46))
            {
                activeHotkeyText = "Ctrl + Alt + F";
            }
            else if (NativeMethods.RegisterHotKey(Handle, HOTKEY_ID,
                NativeMethods.MOD_CONTROL | NativeMethods.MOD_SHIFT | NativeMethods.MOD_NOREPEAT, 0x4C))
            {
                activeHotkeyText = "Ctrl + Shift + L";
            }
            else if (NativeMethods.RegisterHotKey(Handle, HOTKEY_ID,
                NativeMethods.MOD_ALT | NativeMethods.MOD_SHIFT | NativeMethods.MOD_NOREPEAT, 0x46))
            {
                activeHotkeyText = "Alt + Shift + F";
            }
            else
            {
                activeHotkeyText = "热键被占用";
            }
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == NativeMethods.WM_HOTKEY && m.WParam.ToInt32() == HOTKEY_ID)
            {
                OpenQuickPicker();
            }
            base.WndProc(ref m);
        }

        private void UpdateView()
        {
            if (unlockedVault != null)
            {
                pnlAuth.Visible = false;
                pnlVault.Visible = true;
                RefreshList();
                return;
            }

            bool isSetup = !File.Exists(vaultFilePath);
            pnlVault.Visible = false;
            pnlAuth.Visible = true;
            lblAuthTitle.Text = isSetup ? "欢迎使用 LocalFill 本地快填" : "🔒 保险库已锁定";
            lblAuthDesc.Text = isSetup
                ? "所有手机号、邮箱、账号与密码均通过 PBKDF2 + AES-256 纯本地加密存储，不联网。"
                : "请输入主密码解锁本地保险库，解锁后可在任意软件中使用快捷键填充。";
            lblAuthConfirm.Visible = isSetup;
            txtAuthConfirm.Visible = isSetup;
            btnAuthSubmit.Text = isSetup ? "创建本地加密保险库" : "解锁保险库";
            lblAuthError.Text = "";
            txtAuthPwd.Text = "";
            txtAuthConfirm.Text = "";
        }

        private void OnAuthSubmit(object sender, EventArgs e)
        {
            bool isSetup = !File.Exists(vaultFilePath);
            string pwd = txtAuthPwd.Text;
            if (string.IsNullOrEmpty(pwd) || pwd.Length < 4)
            {
                lblAuthError.Text = "主密码至少需要 4 位字符";
                return;
            }

            if (isSetup)
            {
                if (pwd != txtAuthConfirm.Text)
                {
                    lblAuthError.Text = "两次输入的主密码不一致";
                    return;
                }
                var v = new VaultData
                {
                    version = 1,
                    updatedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                    items = new List<VaultItem>()
                };
                File.WriteAllText(vaultFilePath, CryptoService.EncryptVault(v, pwd), Encoding.UTF8);
                unlockedVault = v;
                currentMasterPassword = pwd;
            }
            else
            {
                try
                {
                    string raw = File.ReadAllText(vaultFilePath, Encoding.UTF8);
                    unlockedVault = CryptoService.DecryptVault(raw, pwd);
                    currentMasterPassword = pwd;
                }
                catch (CryptographicException)
                {
                    lblAuthError.Text = "主密码错误，请重试";
                    return;
                }
            }

            lastActivityUtc = DateTime.UtcNow;
            RebuildTrayMenu();
            UpdateView();
        }

        private void RefreshList()
        {
            lstItems.Items.Clear();
            visibleItems = new List<VaultItem>();
            if (unlockedVault == null) return;
            foreach (var item in unlockedVault.items)
            {
                if (activeCategory != "all" && item.category != activeCategory) continue;
                visibleItems.Add(item);
                if (item.category == "password")
                {
                    lstItems.Items.Add("🔑 " + item.value);
                }
                else if (item.category == "account")
                {
                    string title = string.IsNullOrEmpty(item.label) ? item.username : item.label;
                    lstItems.Items.Add(string.Format("🔐 {0}  —  {1} / {2}", title, item.username, item.password));
                }
                else
                {
                    string icon = item.category == "phone" ? "📱" :
                                  item.category == "email" ? "📧" : "📝";
                    if (string.IsNullOrEmpty(item.label) || item.label == item.value)
                        lstItems.Items.Add(string.Format("{0} {1}", icon, item.value));
                    else
                        lstItems.Items.Add(string.Format("{0} {1}  —  {2}", icon, item.label, item.value));
                }
            }
        }

        private void SaveVault(VaultData vault)
        {
            vault.updatedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            File.WriteAllText(vaultFilePath, CryptoService.EncryptVault(vault, currentMasterPassword), Encoding.UTF8);
            unlockedVault = vault;
            lastActivityUtc = DateTime.UtcNow;
        }

        private void LockVault()
        {
            unlockedVault = null;
            currentMasterPassword = null;
            RebuildTrayMenu();
            UpdateView();
        }

        private void HideToTray()
        {
            Hide();
            trayIcon.ShowBalloonTip(2000, "LocalFill 已最小化到托盘", "按 " + activeHotkeyText + " 可随时呼出快捷填充", ToolTipIcon.Info);
        }

        private void ShowAndActivate()
        {
            Show();
            WindowState = FormWindowState.Normal;
            TopMost = true;
            TopMost = false;
            Activate();
            BringToFront();
        }

        private void RebuildTrayMenu()
        {
            var menu = new ContextMenuStrip();
            menu.Items.Add("⚡ 快捷填充 (" + activeHotkeyText + ")", null, (s, e) => OpenQuickPicker());
            menu.Items.Add("📋 打开管理界面", null, (s, e) => ShowAndActivate());
            menu.Items.Add("🎲 生成强密码并复制", null, (s, e) =>
            {
                SafeSetClipboard(CryptoService.GenerateStrongPassword(16));
                trayIcon.ShowBalloonTip(2000, "LocalFill", "已生成 16 位强密码并复制到剪贴板", ToolTipIcon.Info);
            });
            menu.Items.Add(new ToolStripSeparator());
            if (unlockedVault != null)
            {
                menu.Items.Add("🔒 立即锁定", null, (s, e) => LockVault());
            }
            var startupItem = new ToolStripMenuItem("🚀 开机自动启动") { Checked = IsStartupEnabled() };
            startupItem.Click += (s, e) => { SetStartup(!IsStartupEnabled()); RebuildTrayMenu(); };
            menu.Items.Add(startupItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("❌ 退出", null, (s, e) => ExitApp());
            trayIcon.ContextMenuStrip = menu;
        }

        private bool IsStartupEnabled()
        {
            using (var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run", false))
            {
                return key != null && key.GetValue("LocalFillDesktop") != null;
            }
        }

        private void SetStartup(bool enable)
        {
            using (var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run", true))
            {
                if (key == null) return;
                if (enable) key.SetValue("LocalFillDesktop", "\"" + Application.ExecutablePath + "\"");
                else key.DeleteValue("LocalFillDesktop", false);
            }
        }

        private void OpenQuickPicker()
        {
            IntPtr targetWindow = NativeMethods.GetForegroundWindow();
            if (unlockedVault == null)
            {
                ShowAndActivate();
                return;
            }
            if (unlockedVault.items.Count == 0)
            {
                ShowAndActivate();
                return;
            }

            lastActivityUtc = DateTime.UtcNow;
            using (var picker = new QuickPickerForm(unlockedVault.items))
            {
                if (picker.ShowDialog() != DialogResult.OK || picker.SelectedItem == null) return;
                var item = picker.SelectedItem;
                string mode = picker.FillMode;

                if (mode == "copy")
                {
                    string copyText = item.category == "account" ? (item.password ?? item.username ?? "") : item.value;
                    SafeSetClipboard(copyText);
                    trayIcon.ShowBalloonTip(1500, "LocalFill", "已复制到剪贴板：" + item.label, ToolTipIcon.Info);
                    return;
                }

                NativeMethods.SetForegroundWindow(targetWindow);
                Thread.Sleep(180);

                if (item.category == "account")
                {
                    if (mode == "username") PasteText(item.username ?? "");
                    else if (mode == "password") PasteText(item.password ?? "");
                    else
                    {
                        if (!string.IsNullOrEmpty(item.username))
                        {
                            PasteText(item.username);
                            Thread.Sleep(60);
                            SendKeys.SendWait("{TAB}");
                            Thread.Sleep(60);
                        }
                        if (!string.IsNullOrEmpty(item.password)) PasteText(item.password);
                    }
                }
                else
                {
                    PasteText(item.value ?? "");
                }
            }
        }

        private static bool SafeSetClipboard(string text)
        {
            if (string.IsNullOrEmpty(text)) return false;
            try
            {
                Clipboard.SetDataObject(text, true, 10, 40);
                return true;
            }
            catch
            {
                return false;
            }
        }

        private static string EscapeForSendKeys(string text)
        {
            var sb = new StringBuilder(text.Length * 2);
            foreach (char ch in text)
            {
                if (ch == '+' || ch == '^' || ch == '%' || ch == '~' || ch == '(' || ch == ')' || ch == '{' || ch == '}' || ch == '[' || ch == ']')
                {
                    sb.Append('{').Append(ch).Append('}');
                }
                else
                {
                    sb.Append(ch);
                }
            }
            return sb.ToString();
        }

        private static void PasteText(string text)
        {
            if (string.IsNullOrEmpty(text)) return;
            IDataObject prev = null;
            try { prev = Clipboard.GetDataObject(); } catch { }

            if (SafeSetClipboard(text))
            {
                Thread.Sleep(40);
                SendKeys.SendWait("^v");
                Thread.Sleep(140);
                if (prev != null)
                {
                    try { Clipboard.SetDataObject(prev, true, 3, 30); } catch { }
                }
            }
            else
            {
                // Fallback when clipboard is locked by another application
                SendKeys.SendWait(EscapeForSendKeys(text));
            }
        }

        private void ExitApp()
        {
            exiting = true;
            wakeupEvent.Set();
            if (vaultWatcher != null) vaultWatcher.Dispose();
            NativeMethods.UnregisterHotKey(Handle, HOTKEY_ID);
            trayIcon.Visible = false;
            trayIcon.Dispose();
            Application.Exit();
        }
    }

    static class NativeMessagingHost
    {
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };

        public static void Run()
        {
            string dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "LocalFill");
            Directory.CreateDirectory(dir);
            string vaultFilePath = Path.Combine(dir, "vault.enc.json");

            using (var stdin = Console.OpenStandardInput())
            using (var stdout = Console.OpenStandardOutput())
            {
                byte[] lenBuf = new byte[4];
                while (ReadExact(stdin, lenBuf, 4) == 4)
                {
                    int len = BitConverter.ToInt32(lenBuf, 0);
                    if (len <= 0 || len > 16 * 1024 * 1024) break;

                    byte[] msgBuf = new byte[len];
                    if (ReadExact(stdin, msgBuf, len) != len) break;

                    string respJson;
                    try
                    {
                        var req = Json.Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(msgBuf));
                        respJson = HandleRequest(req, vaultFilePath);
                    }
                    catch (Exception ex)
                    {
                        respJson = Json.Serialize(new Dictionary<string, object>
                        {
                            { "ok", false },
                            { "error", ex.Message }
                        });
                    }

                    byte[] outBytes = Encoding.UTF8.GetBytes(respJson);
                    byte[] outLen = BitConverter.GetBytes(outBytes.Length);
                    stdout.Write(outLen, 0, 4);
                    stdout.Write(outBytes, 0, outBytes.Length);
                    stdout.Flush();
                }
            }
        }

        private static int ReadExact(Stream s, byte[] buf, int count)
        {
            int total = 0;
            while (total < count)
            {
                int r = s.Read(buf, total, count - total);
                if (r <= 0) break;
                total += r;
            }
            return total;
        }

        private static string HandleRequest(Dictionary<string, object> req, string vaultFilePath)
        {
            string action = req != null && req.ContainsKey("action") ? Convert.ToString(req["action"]) : "";
            string pwd = req != null && req.ContainsKey("masterPassword") ? Convert.ToString(req["masterPassword"]) : "";

            switch (action)
            {
                case "STATUS":
                    return Json.Serialize(new Dictionary<string, object>
                    {
                        { "ok", true },
                        { "exists", File.Exists(vaultFilePath) }
                    });

                case "INIT":
                {
                    if (File.Exists(vaultFilePath))
                    {
                        return Json.Serialize(new Dictionary<string, object> { { "ok", false }, { "error", "ALREADY_INITIALIZED" } });
                    }
                    if (string.IsNullOrEmpty(pwd) || pwd.Length < 4)
                    {
                        return Json.Serialize(new Dictionary<string, object> { { "ok", false }, { "error", "PASSWORD_TOO_SHORT" } });
                    }
                    var v = new VaultData
                    {
                        version = 1,
                        updatedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                        items = new List<VaultItem>()
                    };
                    File.WriteAllText(vaultFilePath, CryptoService.EncryptVault(v, pwd), Encoding.UTF8);
                    return Json.Serialize(new Dictionary<string, object> { { "ok", true }, { "vault", v } });
                }

                case "UNLOCK":
                {
                    if (!File.Exists(vaultFilePath))
                    {
                        return Json.Serialize(new Dictionary<string, object> { { "ok", false }, { "error", "NOT_INITIALIZED" } });
                    }
                    try
                    {
                        string raw = File.ReadAllText(vaultFilePath, Encoding.UTF8);
                        var v = CryptoService.DecryptVault(raw, pwd);
                        return Json.Serialize(new Dictionary<string, object> { { "ok", true }, { "vault", v } });
                    }
                    catch (CryptographicException)
                    {
                        return Json.Serialize(new Dictionary<string, object> { { "ok", false }, { "error", "INVALID_PASSWORD" } });
                    }
                }

                case "SAVE":
                {
                    string vaultJson = Json.Serialize(req["vault"]);
                    var v = Json.Deserialize<VaultData>(vaultJson);
                    if (v.items == null) v.items = new List<VaultItem>();
                    File.WriteAllText(vaultFilePath, CryptoService.EncryptVault(v, pwd), Encoding.UTF8);
                    return Json.Serialize(new Dictionary<string, object> { { "ok", true }, { "vault", v } });
                }

                case "CHANGE_PASSWORD":
                {
                    if (!File.Exists(vaultFilePath))
                    {
                        return Json.Serialize(new Dictionary<string, object> { { "ok", false }, { "error", "NOT_INITIALIZED" } });
                    }
                    string oldPwd = Convert.ToString(req["oldPassword"]);
                    string newPwd = Convert.ToString(req["newPassword"]);
                    if (string.IsNullOrEmpty(newPwd) || newPwd.Length < 4)
                    {
                        return Json.Serialize(new Dictionary<string, object> { { "ok", false }, { "error", "PASSWORD_TOO_SHORT" } });
                    }
                    try
                    {
                        string raw = File.ReadAllText(vaultFilePath, Encoding.UTF8);
                        var v = CryptoService.DecryptVault(raw, oldPwd);
                        File.WriteAllText(vaultFilePath, CryptoService.EncryptVault(v, newPwd), Encoding.UTF8);
                        return Json.Serialize(new Dictionary<string, object> { { "ok", true } });
                    }
                    catch (CryptographicException)
                    {
                        return Json.Serialize(new Dictionary<string, object> { { "ok", false }, { "error", "INVALID_PASSWORD" } });
                    }
                }

                case "EXPORT":
                {
                    if (!File.Exists(vaultFilePath))
                    {
                        return Json.Serialize(new Dictionary<string, object> { { "ok", false }, { "error", "NOT_INITIALIZED" } });
                    }
                    string raw = File.ReadAllText(vaultFilePath, Encoding.UTF8);
                    return Json.Serialize(new Dictionary<string, object> { { "ok", true }, { "raw", raw } });
                }

                case "IMPORT":
                {
                    string raw = Convert.ToString(req["raw"]);
                    try
                    {
                        var v = CryptoService.DecryptVault(raw, pwd);
                        File.WriteAllText(vaultFilePath, raw, Encoding.UTF8);
                        return Json.Serialize(new Dictionary<string, object> { { "ok", true }, { "vault", v } });
                    }
                    catch (CryptographicException)
                    {
                        return Json.Serialize(new Dictionary<string, object> { { "ok", false }, { "error", "INVALID_PASSWORD" } });
                    }
                }

                default:
                    return Json.Serialize(new Dictionary<string, object> { { "ok", false }, { "error", "UNKNOWN_ACTION" } });
            }
        }
    }

    static class Program
    {
        [STAThread]
        static void Main()
        {
#if NATIVE_HOST_ONLY
            NativeMessagingHost.Run();
            return;
#else
            bool createdNew;
            using (var mutex = new Mutex(true, "LocalFillDesktopSingleInstanceMutex", out createdNew))
            using (var wakeupEvent = new EventWaitHandle(false, EventResetMode.AutoReset, "LocalFillDesktopWakeupEvent"))
            {
                if (!createdNew)
                {
                    wakeupEvent.Set();
                    return;
                }
                NativeMethods.SetProcessDPIAware();
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new MainForm(wakeupEvent));
            }
#endif
        }
    }
}
