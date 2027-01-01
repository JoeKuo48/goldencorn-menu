using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using GoldenCornOrder.Data;
using GoldenCornOrder.Models;

namespace GoldenCornOrder.Services
{
    public class AmegoIssueResult
    {
        public bool Success { get; set; }
        public string Message { get; set; } = string.Empty;
        public string? InvoiceNumber { get; set; }
        public string? RandomNumber { get; set; }
        public string? Barcode { get; set; }
        public string? QrCodeLeft { get; set; }
        public string? QrCodeRight { get; set; }
        public DateTime? IssuedAt { get; set; }
        public string SellerTaxId { get; set; } = string.Empty;
        public string SellerName { get; set; } = string.Empty;
        public string? CarrierId { get; set; }
        public string? BuyerTaxId { get; set; }
        public string? BuyerTitle { get; set; }
        public decimal TotalAmount { get; set; }
        public bool ShouldPrintInvoiceProof { get; set; } // true = 印證明聯+明細; false = 僅印銷貨明細(已存載具)
    }

    public class AmegoInvoiceService
    {
        private const string AmegoF0401Url = "https://invoice-api.amego.tw/json/f0401";
        private const string AmegoF0501Url = "https://invoice-api.amego.tw/json/f0501";
        private const string SandboxTaxId = "12345678";
        private const string SandboxAppKey = "sHeq7t8G1wiQvhAuIM27";

        private static readonly Regex MobileCarrierRegex = new(@"^\/[0-9A-Z.\-+]{7}$", RegexOptions.Compiled);
        private static readonly Regex TaxIdRegex = new(@"^\d{8}$", RegexOptions.Compiled);

        private readonly HttpClient _httpClient;
        private readonly AppDbContext _context;
        private readonly ILogger<AmegoInvoiceService> _logger;

        public AmegoInvoiceService(HttpClient httpClient, AppDbContext context, ILogger<AmegoInvoiceService> logger)
        {
            _httpClient = httpClient;
            _context = context;
            _logger = logger;
        }

        public static string? NormalizeCarrierId(string? raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return null;
            var cleaned = raw.Trim().ToUpperInvariant().Replace(" ", "");
            if (!cleaned.StartsWith("/") && cleaned.Length == 7)
            {
                cleaned = "/" + cleaned;
            }
            return cleaned;
        }

        public static bool IsValidMobileCarrier(string? carrier)
        {
            if (string.IsNullOrWhiteSpace(carrier)) return false;
            return MobileCarrierRegex.IsMatch(carrier);
        }

        public static string? NormalizeTaxId(string? raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return null;
            var cleaned = raw.Trim().Replace(" ", "").Replace("-", "");
            return cleaned;
        }

        public static bool IsValidTaxId(string? taxId)
        {
            if (string.IsNullOrWhiteSpace(taxId)) return false;
            return TaxIdRegex.IsMatch(taxId);
        }

        public async Task<(bool Enabled, bool IsSandbox, bool UberEatsOnly, string TaxId, string AppKey, string SellerName)> GetConfigAsync()
        {
            var settings = await _context.StoreSettings.ToDictionaryAsync(s => s.Key, s => s.Value);
            var enabled = settings.TryGetValue("AmegoEnabled", out var en) && en == "true";
            var isSandbox = !settings.TryGetValue("AmegoSandboxMode", out var sb) || sb == "true";
            var uberEatsOnly = !settings.TryGetValue("AmegoUberEatsOnly", out var ueOnly) || ueOnly != "false";

            var envTaxId = Environment.GetEnvironmentVariable("AMEGO_TAX_ID")?.Trim();
            var envAppKey = Environment.GetEnvironmentVariable("AMEGO_APP_KEY")?.Trim();

            var sellerName = settings.GetValueOrDefault("AmegoSellerName", "微倫米有限公司");
            if (string.IsNullOrWhiteSpace(sellerName)) sellerName = "微倫米有限公司";

            if (isSandbox)
            {
                return (enabled, true, uberEatsOnly, SandboxTaxId, SandboxAppKey, $"{sellerName}(測試)");
            }

            var taxId = !string.IsNullOrWhiteSpace(envTaxId)
                ? envTaxId
                : settings.GetValueOrDefault("AmegoSellerTaxId", "62053728").Trim();

            var appKey = !string.IsNullOrWhiteSpace(envAppKey)
                ? envAppKey
                : settings.GetValueOrDefault("AmegoAppKey", "").Trim();

            return (enabled, false, uberEatsOnly, taxId, appKey, sellerName);
        }

        public async Task<AmegoIssueResult> IssueOrderInvoiceAsync(
            Order order,
            string? overrideCarrierId = null,
            string? overrideBuyerTaxId = null,
            string? overrideBuyerTitle = null)
        {
            var cfg = await GetConfigAsync();
            if (!cfg.Enabled)
            {
                return new AmegoIssueResult { Success = false, Message = "光貿電子發票尚未在「門市設定」啟用" };
            }

            if (string.IsNullOrWhiteSpace(cfg.TaxId) || string.IsNullOrWhiteSpace(cfg.AppKey))
            {
                return new AmegoIssueResult { Success = false, Message = "尚未設定光貿統一編號或 App Key，請至「門市與安全設定」填寫" };
            }

            if (order.InvoiceStatus == "Issued" && !string.IsNullOrWhiteSpace(order.InvoiceNumber))
            {
                var hasCarrierAlready = !string.IsNullOrWhiteSpace(order.CarrierId) && string.IsNullOrWhiteSpace(order.BuyerTaxId);
                return new AmegoIssueResult
                {
                    Success = true,
                    Message = $"此訂單已開立發票：{order.InvoiceNumber}",
                    InvoiceNumber = order.InvoiceNumber,
                    RandomNumber = order.InvoiceRandomNumber,
                    Barcode = order.InvoiceBarcode,
                    QrCodeLeft = order.InvoiceQrLeft,
                    QrCodeRight = order.InvoiceQrRight,
                    IssuedAt = order.InvoiceIssuedAt,
                    SellerTaxId = cfg.TaxId,
                    SellerName = cfg.SellerName,
                    CarrierId = order.CarrierId,
                    BuyerTaxId = order.BuyerTaxId,
                    BuyerTitle = order.BuyerTitle,
                    TotalAmount = order.TotalAmount,
                    ShouldPrintInvoiceProof = !hasCarrierAlready
                };
            }

            var carrier = NormalizeCarrierId(overrideCarrierId ?? order.CarrierId);
            var buyerTaxId = NormalizeTaxId(overrideBuyerTaxId ?? order.BuyerTaxId);
            var buyerTitle = (overrideBuyerTitle ?? order.BuyerTitle)?.Trim();

            if (!string.IsNullOrWhiteSpace(buyerTaxId) && !IsValidTaxId(buyerTaxId))
            {
                return new AmegoIssueResult { Success = false, Message = "公司統一編號格式錯誤，必須為 8 碼數字" };
            }

            if (string.IsNullOrWhiteSpace(buyerTaxId) && !string.IsNullOrWhiteSpace(carrier) && !IsValidMobileCarrier(carrier))
            {
                return new AmegoIssueResult { Success = false, Message = "手機條碼載具格式錯誤（應為 / 開頭共 8 碼，例如 /ABC+123）" };
            }

            // B2B (有統編) 不走手機載具，依法列印紙本證明聯
            if (!string.IsNullOrWhiteSpace(buyerTaxId))
            {
                carrier = null;
            }

            order.CarrierId = carrier;
            order.BuyerTaxId = buyerTaxId;
            order.BuyerTitle = buyerTitle;

            var items = new List<object>();
            if (order.Items != null && order.Items.Count > 0)
            {
                foreach (var it in order.Items)
                {
                    var desc = it.MenuItemName;
                    if (!string.IsNullOrWhiteSpace(it.SelectedOptionsSummary))
                    {
                        var compactOpt = it.SelectedOptionsSummary
                            .Replace("美式餐盤自選配料:", "")
                            .Replace("限量加購:", "+")
                            .Trim();
                        desc = $"{it.MenuItemName}({compactOpt})";
                    }
                    if (desc.Length > 200) desc = desc.Substring(0, 200);

                    items.Add(new
                    {
                        Description = desc,
                        Quantity = it.Quantity.ToString(),
                        UnitPrice = ((int)Math.Round(it.UnitPrice, MidpointRounding.AwayFromZero)).ToString(),
                        Amount = ((int)Math.Round(it.SubTotal, MidpointRounding.AwayFromZero)).ToString(),
                        Remark = it.ItemNote ?? "",
                        TaxType = "1"
                    });
                }
            }
            else
            {
                var amtInt = ((int)Math.Round(order.TotalAmount, MidpointRounding.AwayFromZero)).ToString();
                items.Add(new
                {
                    Description = "Golden Corn 美式餐點",
                    Quantity = "1",
                    UnitPrice = amtInt,
                    Amount = amtInt,
                    Remark = "",
                    TaxType = "1"
                });
            }

            var safeBuyerName = !string.IsNullOrWhiteSpace(buyerTaxId)
                ? (string.IsNullOrWhiteSpace(buyerTitle) ? buyerTaxId : buyerTitle)
                : SanitizeBuyerName(order.CustomerName);

            var uniqueOrderId = string.IsNullOrWhiteSpace(order.InvoiceError)
                ? order.OrderNumber
                : $"{order.OrderNumber}-{DateTimeOffset.UtcNow.ToUnixTimeSeconds() % 10000}";

            var result = await SendF0401Async(
                cfg.TaxId,
                cfg.AppKey,
                cfg.SellerName,
                uniqueOrderId,
                safeBuyerName,
                buyerTaxId,
                carrier,
                order.TotalAmount,
                items,
                $"單號:{order.OrderNumber}");

            if (result.Success)
            {
                order.InvoiceStatus = "Issued";
                order.InvoiceNumber = result.InvoiceNumber;
                order.InvoiceRandomNumber = result.RandomNumber;
                order.InvoiceBarcode = result.Barcode;
                order.InvoiceQrLeft = result.QrCodeLeft;
                order.InvoiceQrRight = result.QrCodeRight;
                order.InvoiceIssuedAt = result.IssuedAt ?? TaiwanTimeHelper.Now;
                order.InvoiceError = null;
            }
            else
            {
                order.InvoiceStatus = "Failed";
                order.InvoiceError = result.Message;
            }

            order.UpdatedAt = TaiwanTimeHelper.Now;
            await _context.SaveChangesAsync();

            return result;
        }

        public async Task<AmegoIssueResult> IssueManualInvoiceAsync(ManualInvoiceDto dto)
        {
            var cfg = await GetConfigAsync();
            if (!cfg.Enabled)
            {
                return new AmegoIssueResult { Success = false, Message = "光貿電子發票尚未在「門市設定」啟用" };
            }

            if (string.IsNullOrWhiteSpace(cfg.TaxId) || string.IsNullOrWhiteSpace(cfg.AppKey))
            {
                return new AmegoIssueResult { Success = false, Message = "尚未設定光貿統一編號或 App Key" };
            }

            if (dto.Amount <= 0)
            {
                return new AmegoIssueResult { Success = false, Message = "發票金額必須大於 0" };
            }

            var carrier = NormalizeCarrierId(dto.CarrierId);
            var buyerTaxId = NormalizeTaxId(dto.BuyerTaxId);
            var buyerTitle = dto.BuyerTitle?.Trim();

            if (!string.IsNullOrWhiteSpace(buyerTaxId) && !IsValidTaxId(buyerTaxId))
            {
                return new AmegoIssueResult { Success = false, Message = "公司統一編號格式錯誤，必須為 8 碼數字" };
            }

            if (string.IsNullOrWhiteSpace(buyerTaxId) && !string.IsNullOrWhiteSpace(carrier) && !IsValidMobileCarrier(carrier))
            {
                return new AmegoIssueResult { Success = false, Message = "手機條碼載具格式錯誤（應為 / 開頭共 8 碼）" };
            }

            if (!string.IsNullOrWhiteSpace(buyerTaxId))
            {
                carrier = null;
            }

            var prefix = string.Equals(dto.Source, "WalkIn", StringComparison.OrdinalIgnoreCase) ? "WI" : "UE";
            var orderId = $"{prefix}-{TaiwanTimeHelper.Now:yyyyMMddHHmmss}";
            var itemName = string.IsNullOrWhiteSpace(dto.ItemName)
                ? (prefix == "UE" ? "Uber Eats 美式煙燻餐點" : "Golden Corn 現場餐點")
                : dto.ItemName.Trim();

            var amtInt = ((int)Math.Round(dto.Amount, MidpointRounding.AwayFromZero)).ToString();
            var items = new List<object>
            {
                new
                {
                    Description = itemName,
                    Quantity = "1",
                    UnitPrice = amtInt,
                    Amount = amtInt,
                    Remark = dto.Remark?.Trim() ?? "",
                    TaxType = "1"
                }
            };

            var buyerName = !string.IsNullOrWhiteSpace(buyerTaxId)
                ? (string.IsNullOrWhiteSpace(buyerTitle) ? buyerTaxId : buyerTitle)
                : "消費者";

            return await SendF0401Async(
                cfg.TaxId,
                cfg.AppKey,
                cfg.SellerName,
                orderId,
                buyerName,
                buyerTaxId,
                carrier,
                dto.Amount,
                items,
                dto.Remark?.Trim() ?? (prefix == "UE" ? "Uber Eats 訂單" : "現場手動開立"));
        }

        public async Task<(bool Success, string Message)> VoidInvoiceAsync(string invoiceNumber, int? orderId = null)
        {
            var cfg = await GetConfigAsync();
            if (string.IsNullOrWhiteSpace(cfg.TaxId) || string.IsNullOrWhiteSpace(cfg.AppKey))
            {
                return (false, "尚未設定光貿統一編號或 App Key");
            }

            var invNum = (invoiceNumber ?? "").Trim().Replace("-", "").ToUpperInvariant();
            if (string.IsNullOrWhiteSpace(invNum))
            {
                return (false, "請提供要作廢的發票號碼");
            }

            var payload = new[] { new { CancelInvoiceNumber = invNum } };
            var (ok, msg, _) = await PostAmegoAsync(AmegoF0501Url, cfg.TaxId, cfg.AppKey, payload);

            if (ok && orderId.HasValue)
            {
                var order = await _context.Orders.FindAsync(orderId.Value);
                if (order != null)
                {
                    order.InvoiceStatus = "Voided";
                    order.UpdatedAt = TaiwanTimeHelper.Now;
                    await _context.SaveChangesAsync();
                }
            }

            return (ok, ok ? $"發票 {invNum} 已成功作廢" : msg);
        }

        private async Task<AmegoIssueResult> SendF0401Async(
            string sellerTaxId,
            string appKey,
            string sellerName,
            string orderId,
            string buyerName,
            string? buyerTaxId,
            string? carrierId,
            decimal totalAmount,
            List<object> productItems,
            string remark)
        {
            var totalInt = (int)Math.Round(totalAmount, MidpointRounding.AwayFromZero);
            var isB2B = !string.IsNullOrWhiteSpace(buyerTaxId);

            int salesAmount;
            int taxAmount;
            if (isB2B)
            {
                salesAmount = (int)Math.Round(totalInt / 1.05m, MidpointRounding.AwayFromZero);
                taxAmount = totalInt - salesAmount;
            }
            else
            {
                // B2C (消費者無統編): 台灣 MIG 4.0 規範 SalesAmount = 含稅總計, TaxAmount = 0
                salesAmount = totalInt;
                taxAmount = 0;
            }

            var invoiceData = new
            {
                OrderId = orderId,
                BuyerIdentifier = isB2B ? buyerTaxId! : "0000000000",
                BuyerName = buyerName,
                BuyerAddress = "",
                BuyerTelephoneNumber = "",
                BuyerEmailAddress = "",
                MainRemark = remark ?? "",
                CarrierType = !isB2B && !string.IsNullOrWhiteSpace(carrierId) ? "3J0002" : "",
                CarrierId1 = !isB2B && !string.IsNullOrWhiteSpace(carrierId) ? carrierId! : "",
                CarrierId2 = !isB2B && !string.IsNullOrWhiteSpace(carrierId) ? carrierId! : "",
                NPOBAN = "",
                ProductItem = productItems,
                SalesAmount = salesAmount.ToString(),
                FreeTaxSalesAmount = "0",
                ZeroTaxSalesAmount = "0",
                TaxType = "1",
                TaxRate = "0.05",
                TaxAmount = taxAmount.ToString(),
                TotalAmount = totalInt.ToString(),
                DetailVat = 1
            };

            var (ok, msg, root) = await PostAmegoAsync(AmegoF0401Url, sellerTaxId, appKey, invoiceData);
            if (!ok || root == null)
            {
                return new AmegoIssueResult { Success = false, Message = msg };
            }

            string? GetStr(string prop)
            {
                if (root.Value.TryGetProperty(prop, out var el))
                {
                    return el.ValueKind == JsonValueKind.String ? el.GetString() : el.ToString();
                }
                return null;
            }

            var hasCarrierOnly = !isB2B && !string.IsNullOrWhiteSpace(carrierId);

            return new AmegoIssueResult
            {
                Success = true,
                Message = hasCarrierOnly ? "電子發票已開立並存入載具" : "電子發票開立成功",
                InvoiceNumber = GetStr("invoice_number"),
                RandomNumber = GetStr("random_number"),
                Barcode = GetStr("barcode"),
                QrCodeLeft = GetStr("qrcode_left"),
                QrCodeRight = GetStr("qrcode_right"),
                IssuedAt = TaiwanTimeHelper.Now,
                SellerTaxId = sellerTaxId,
                SellerName = sellerName,
                CarrierId = carrierId,
                BuyerTaxId = buyerTaxId,
                BuyerTitle = isB2B ? buyerName : null,
                TotalAmount = totalInt,
                ShouldPrintInvoiceProof = !hasCarrierOnly
            };
        }

        private async Task<(bool Ok, string Message, JsonElement? Root)> PostAmegoAsync(
            string url, string sellerTaxId, string appKey, object dataObj)
        {
            try
            {
                var jsonOpts = new JsonSerializerOptions
                {
                    Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping
                };
                var dataJson = JsonSerializer.Serialize(dataObj, jsonOpts);
                var unixTime = DateTimeOffset.UtcNow.ToUnixTimeSeconds().ToString();
                var sign = ComputeMd5Hex(dataJson + unixTime + appKey);

                var form = new FormUrlEncodedContent(new Dictionary<string, string>
                {
                    ["invoice"] = sellerTaxId,
                    ["data"] = dataJson,
                    ["time"] = unixTime,
                    ["sign"] = sign
                });

                var response = await _httpClient.PostAsync(url, form);
                var raw = await response.Content.ReadAsStringAsync();

                using var doc = JsonDocument.Parse(raw);
                var root = doc.RootElement.Clone();

                int code = -1;
                if (root.TryGetProperty("code", out var codeEl))
                {
                    if (codeEl.ValueKind == JsonValueKind.Number) code = codeEl.GetInt32();
                    else int.TryParse(codeEl.GetString(), out code);
                }

                var msg = root.TryGetProperty("msg", out var msgEl) ? (msgEl.GetString() ?? "") : raw;
                if (code == 0)
                {
                    return (true, string.IsNullOrWhiteSpace(msg) ? "OK" : msg, root);
                }

                _logger.LogWarning("Amego API returned error code {Code}: {Msg}", code, msg);
                return (false, $"光貿發票錯誤 ({code})：{msg}", root);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Failed to call Amego API");
                return (false, $"呼叫光貿 API 失敗：{ex.Message}", null);
            }
        }

        private static string ComputeMd5Hex(string input)
        {
            var hash = MD5.HashData(Encoding.UTF8.GetBytes(input));
            var sb = new StringBuilder(hash.Length * 2);
            foreach (var b in hash) sb.Append(b.ToString("x2"));
            return sb.ToString();
        }

        private static string SanitizeBuyerName(string? name)
        {
            if (string.IsNullOrWhiteSpace(name)) return "消費者";
            var n = name.Trim();
            if (Regex.IsMatch(n, @"^0+$")) return "消費者";
            return n.Length > 30 ? n.Substring(0, 30) : n;
        }
    }
}
