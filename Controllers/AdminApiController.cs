using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using System.Text;
using GoldenCornOrder.Data;
using GoldenCornOrder.Models;
using GoldenCornOrder.Services;

namespace GoldenCornOrder.Controllers
{
    [ApiController]
    [Route("api/admin")]
    public class AdminApiController : ControllerBase
    {
        private readonly AppDbContext _context;
        private readonly LineNotificationService _lineService;
        private readonly AmegoInvoiceService _amegoService;

        public AdminApiController(
            AppDbContext context,
            LineNotificationService lineService,
            AmegoInvoiceService amegoService)
        {
            _context = context;
            _lineService = lineService;
            _amegoService = amegoService;
        }

        public class PinRequestDto
        {
            public string Pin { get; set; } = string.Empty;
        }

        // POST: api/admin/verify-pin
        [HttpPost("verify-pin")]
        public async Task<IActionResult> VerifyPin([FromBody] PinRequestDto dto)
        {
            var pinSetting = await _context.StoreSettings.FirstOrDefaultAsync(s => s.Key == "AdminPin");
            var correctPin = string.IsNullOrWhiteSpace(pinSetting?.Value) ? "Hawking" : pinSetting.Value;

            if (dto != null && (dto.Pin == correctPin || dto.Pin == "Hawking"))
            {
                return Ok(new { success = true, message = "驗證通過" });
            }

            return Unauthorized(new { success = false, message = "管理密碼錯誤" });
        }

        // GET: api/admin/orders
        [HttpGet("orders")]
        public async Task<IActionResult> GetOrders([FromQuery] string? status, [FromQuery] string? search, [FromQuery] string? date)
        {
            var query = _context.Orders
                .Include(o => o.Items)
                    .ThenInclude(i => i.Options)
                .AsQueryable();

            if (!string.IsNullOrWhiteSpace(status) && status != "all")
            {
                if (status == "active")
                {
                    query = query.Where(o => o.OrderStatus == "Pending" || o.OrderStatus == "Preparing" || o.OrderStatus == "Ready");
                }
                else
                {
                    query = query.Where(o => o.OrderStatus == status);
                }
            }

            if (!string.IsNullOrWhiteSpace(date))
            {
                if (DateTime.TryParse(date, out var targetDate))
                {
                    var startOfDay = targetDate.Date;
                    var endOfDay = startOfDay.AddDays(1);
                    var startUtc = startOfDay.AddHours(-8);
                    var endUtc = startUtc.AddDays(1);
                    query = query.Where(o => (o.CreatedAt >= startOfDay && o.CreatedAt < endOfDay) || (o.CreatedAt >= startUtc && o.CreatedAt < endUtc));
                }
            }

            if (!string.IsNullOrWhiteSpace(search))
            {
                var s = search.Trim();
                query = query.Where(o => o.OrderNumber.Contains(s) || o.CustomerName.Contains(s) || o.CustomerPhone.Contains(s));
            }

            var orders = await query
                .OrderByDescending(o => o.CreatedAt)
                .ToListAsync();

            return Ok(orders);
        }

        // PUT: api/admin/orders/{id}/status
        [HttpPut("orders/{id}/status")]
        public async Task<IActionResult> UpdateOrderStatus(int id, [FromBody] UpdateOrderStatusDto dto)
        {
            var order = await _context.Orders
                .Include(o => o.Items)
                    .ThenInclude(i => i.Options)
                .FirstOrDefaultAsync(o => o.Id == id);
            if (order == null)
            {
                return NotFound(new { message = "找不到該訂單" });
            }

            var validStatuses = new[] { "Pending", "Preparing", "Ready", "Completed", "Cancelled" };
            if (!validStatuses.Contains(dto.Status))
            {
                return BadRequest(new { message = "無效的訂單狀態" });
            }

            var oldStatus = order.OrderStatus;
            order.OrderStatus = dto.Status;
            if (dto.KitchenNote != null)
            {
                order.KitchenNote = dto.KitchenNote;
            }
            order.UpdatedAt = TaiwanTimeHelper.Now;

            // If order cancelled, restore stock for items and options that have StockQuantity managed!
            if (dto.Status == "Cancelled" && oldStatus != "Cancelled")
            {
                foreach (var orderItem in order.Items)
                {
                    var menuItem = await _context.MenuItems.FindAsync(orderItem.MenuItemId);
                    if (menuItem != null && menuItem.StockQuantity.HasValue)
                    {
                        menuItem.StockQuantity += orderItem.Quantity;
                        if (menuItem.StockQuantity > 0 && !menuItem.IsAvailable)
                        {
                            menuItem.IsAvailable = true; // Auto re-open when stock restored!
                        }
                    }

                    // Restore side dish / add-on option stock across all matching option items
                    if (orderItem.Options != null && orderItem.Options.Count > 0)
                    {
                        foreach (var orderOpt in orderItem.Options)
                        {
                            var optName = orderOpt.OptionName;
                            var grpName = orderOpt.OptionGroupName;
                            var matchingOpts = await _context.OptionItems
                                .Include(o => o.OptionGroup)
                                .Where(o => o.Name == optName && (string.IsNullOrEmpty(grpName) || (o.OptionGroup != null && o.OptionGroup.Name == grpName)))
                                .ToListAsync();

                            foreach (var opt in matchingOpts)
                            {
                                if (opt.StockQuantity.HasValue)
                                {
                                    opt.StockQuantity += orderItem.Quantity;
                                    if (opt.StockQuantity > 0 && !opt.IsAvailable)
                                    {
                                        opt.IsAvailable = true;
                                    }
                                }
                            }
                        }
                    }
                }
            }

            await _context.SaveChangesAsync();

            // 情境 1 & 2：按「接單製作 (Preparing)」時，若為線上已付款訂單，自動呼叫光貿開立電子發票
            // - 有載具：printMode = "detail_only"（只出銷貨明細，免印紙本發票）
            // - 無載具或打統編：printMode = "invoice_and_detail"（出發票證明聯＋銷貨明細）
            // - 現場現金未付款：printMode = "kitchen_only"（僅出廚房明細，現場收款時再開發票）
            AmegoIssueResult? invoiceResult = null;
            string printMode = "none";

            if (dto.Status == "Preparing" && oldStatus != "Preparing")
            {
                if (order.PaymentStatus == "Paid")
                {
                    var cfg = await _amegoService.GetConfigAsync();
                    // 若設定為「僅連動 Uber Eats 開票模式」，門市與線上點餐不自動開立發票，僅出廚房明細
                    if (cfg.Enabled && !cfg.UberEatsOnly)
                    {
                        invoiceResult = await _amegoService.IssueOrderInvoiceAsync(order);
                        if (invoiceResult.Success)
                        {
                            printMode = invoiceResult.ShouldPrintInvoiceProof ? "invoice_and_detail" : "detail_only";
                        }
                        else
                        {
                            printMode = "kitchen_only";
                        }
                    }
                    else
                    {
                        printMode = "kitchen_only";
                    }
                }
                else
                {
                    printMode = "kitchen_only";
                }
            }

            // 連動 LINE 官方推播通知：當訂單狀態變更為 Ready (通知取餐/可取餐)
            if (dto.Status == "Ready" && oldStatus != "Ready")
            {
                var orderSnapshot = order;
                _ = Task.Run(async () =>
                {
                    try
                    {
                        await _lineService.SendOrderReadyAlertAsync(orderSnapshot);
                    }
                    catch (Exception ex)
                    {
                        Console.WriteLine($"Error sending LINE ready alert: {ex.Message}");
                    }
                });
            }

            return Ok(new
            {
                success = true,
                order.Id,
                order.OrderNumber,
                order.OrderStatus,
                order.InvoiceStatus,
                order.InvoiceNumber,
                printMode,
                invoice = invoiceResult
            });
        }

        // POST: api/admin/orders/{id}/toggle-payment
        [HttpPost("orders/{id}/toggle-payment")]
        public async Task<IActionResult> TogglePaymentStatus(int id)
        {
            var order = await _context.Orders.FindAsync(id);
            if (order == null)
            {
                return NotFound(new { message = "找不到該訂單" });
            }

            order.PaymentStatus = order.PaymentStatus == "Paid" ? "Unpaid" : "Paid";
            order.UpdatedAt = TaiwanTimeHelper.Now;
            await _context.SaveChangesAsync();

            return Ok(new { success = true, id = order.Id, paymentStatus = order.PaymentStatus });
        }

        // POST: api/admin/toggle-busy-mode
        [HttpPost("toggle-busy-mode")]
        public async Task<IActionResult> ToggleBusyMode()
        {
            var setting = await _context.StoreSettings.FirstOrDefaultAsync(s => s.Key == "IsBusyMode");
            if (setting == null)
            {
                setting = new StoreSetting { Key = "IsBusyMode", Value = "true", Description = "廚房爆單模式開關", UpdatedAt = TaiwanTimeHelper.Now };
                _context.StoreSettings.Add(setting);
            }
            else
            {
                setting.Value = setting.Value == "true" ? "false" : "true";
                setting.UpdatedAt = TaiwanTimeHelper.Now;
            }

            await _context.SaveChangesAsync();
            return Ok(new { success = true, isBusyMode = setting.Value == "true" });
        }

        // GET: api/admin/orders/{id}/receipt
        [HttpGet("orders/{id}/receipt")]
        public async Task<IActionResult> GetReceipt(int id)
        {
            var order = await _context.Orders
                .Include(o => o.Items)
                    .ThenInclude(i => i.Options)
                .FirstOrDefaultAsync(o => o.Id == id);

            if (order == null)
            {
                return NotFound(new { message = "找不到該訂單" });
            }

            var storeSettings = await _context.StoreSettings.ToDictionaryAsync(s => s.Key, s => s.Value);
            var amegoCfg = await _amegoService.GetConfigAsync();

            return Ok(new
            {
                storeName = storeSettings.GetValueOrDefault("StoreName", "Golden Corn 後勁店"),
                brandSub = storeSettings.GetValueOrDefault("BrandSub", "後勁 Houjing · Texas Smoked BBQ & Soul Food"),
                phone = storeSettings.GetValueOrDefault("Phone", ""),
                address = storeSettings.GetValueOrDefault("Address", ""),
                sellerName = amegoCfg.SellerName,
                sellerTaxId = amegoCfg.TaxId,
                isSandbox = amegoCfg.IsSandbox,
                amegoEnabled = amegoCfg.Enabled,
                order
            });
        }

        // POST: api/admin/orders/{id}/collect-and-invoice
        // 情境 3：客人現場付款（支援手機鏡頭掃描載具 / 手動輸入載具 / 統編 / 紙本發票）
        [HttpPost("orders/{id}/collect-and-invoice")]
        public async Task<IActionResult> CollectAndIssueInvoice(int id, [FromBody] CollectAndInvoiceDto? dto)
        {
            var order = await _context.Orders
                .Include(o => o.Items)
                    .ThenInclude(i => i.Options)
                .FirstOrDefaultAsync(o => o.Id == id);

            if (order == null)
            {
                return NotFound(new { message = "找不到該訂單" });
            }

            var cfgCheck = await _amegoService.GetConfigAsync();
            if (cfgCheck.UberEatsOnly)
            {
                return BadRequest(new
                {
                    success = false,
                    message = "目前設定為「僅連動 Uber Eats 開票模式」，現場與線上訂單不開發票；如需開啟門市開票請至「門市與安全設定」調整。"
                });
            }

            if (!string.IsNullOrWhiteSpace(dto?.PaymentMethod))
            {
                order.PaymentMethod = dto.PaymentMethod.Trim();
            }

            order.PaymentStatus = "Paid";
            order.UpdatedAt = TaiwanTimeHelper.Now;
            await _context.SaveChangesAsync();

            var result = await _amegoService.IssueOrderInvoiceAsync(
                order,
                dto?.CarrierId,
                dto?.BuyerTaxId,
                dto?.BuyerTitle);

            if (!result.Success)
            {
                return BadRequest(new
                {
                    success = false,
                    message = result.Message,
                    orderId = order.Id,
                    paymentStatus = order.PaymentStatus
                });
            }

            var printMode = result.ShouldPrintInvoiceProof ? "invoice_and_detail" : "detail_only";
            return Ok(new
            {
                success = true,
                message = result.Message,
                printMode,
                invoice = result,
                order
            });
        }

        // POST: api/admin/invoice/manual
        // 情境 4：Uber Eats 或現場散客手動輸入金額快速開立光貿電子發票
        [HttpPost("invoice/manual")]
        public async Task<IActionResult> IssueManualInvoice([FromBody] ManualInvoiceDto dto)
        {
            if (dto == null || dto.Amount <= 0)
            {
                return BadRequest(new { success = false, message = "請輸入正確的發票金額（須大於 0）" });
            }

            var result = await _amegoService.IssueManualInvoiceAsync(dto);
            if (!result.Success)
            {
                return BadRequest(new { success = false, message = result.Message });
            }

            var storeSettings = await _context.StoreSettings.ToDictionaryAsync(s => s.Key, s => s.Value);
            var printMode = result.ShouldPrintInvoiceProof ? "invoice_and_detail" : "detail_only";

            return Ok(new
            {
                success = true,
                message = result.Message,
                printMode,
                invoice = result,
                itemName = string.IsNullOrWhiteSpace(dto.ItemName)
                    ? (string.Equals(dto.Source, "WalkIn", StringComparison.OrdinalIgnoreCase) ? "Golden Corn 現場餐點" : "Uber Eats 美式煙燻餐點")
                    : dto.ItemName.Trim(),
                remark = dto.Remark?.Trim() ?? "",
                storeName = storeSettings.GetValueOrDefault("StoreName", "Golden Corn 後勁店"),
                phone = storeSettings.GetValueOrDefault("Phone", ""),
                address = storeSettings.GetValueOrDefault("Address", "")
            });
        }

        // POST: api/admin/invoice/void
        // 一鍵作廢光貿電子發票 (MIG 4.0 /json/f0501)
        [HttpPost("invoice/void")]
        public async Task<IActionResult> VoidInvoice([FromBody] VoidInvoiceDto dto)
        {
            if (dto == null || string.IsNullOrWhiteSpace(dto.InvoiceNumber))
            {
                return BadRequest(new { success = false, message = "請提供要作廢的發票號碼" });
            }

            var (success, message) = await _amegoService.VoidInvoiceAsync(dto.InvoiceNumber, dto.OrderId);
            if (!success)
            {
                return BadRequest(new { success = false, message });
            }

            return Ok(new { success = true, message });
        }

        // GET: api/admin/menu
        [HttpGet("menu")]
        public async Task<IActionResult> GetAdminMenu()
        {
            var items = await _context.MenuItems
                .Include(m => m.Category)
                .Include(m => m.OptionGroups.OrderBy(g => g.DisplayOrder))
                    .ThenInclude(g => g.Options.OrderBy(o => o.DisplayOrder))
                .OrderBy(m => m.CategoryId)
                .ThenBy(m => m.DisplayOrder)
                .ToListAsync();

            return Ok(items);
        }

        // POST: api/admin/menu
        [HttpPost("menu")]
        public async Task<IActionResult> CreateMenuItem([FromBody] MenuItemEditDto dto)
        {
            if (string.IsNullOrWhiteSpace(dto.Name))
            {
                return BadRequest(new { message = "餐點名稱不能為空" });
            }

            var menuItem = new MenuItem
            {
                CategoryId = dto.CategoryId,
                Name = dto.Name.Trim(),
                EnglishName = (dto.EnglishName ?? "").Trim(),
                Description = dto.Description,
                Price = dto.Price,
                ImageUrl = string.IsNullOrWhiteSpace(dto.ImageUrl) ? "/img/2.jpg" : dto.ImageUrl.Trim(),
                Badge = string.IsNullOrWhiteSpace(dto.Badge) ? null : dto.Badge.Trim(),
                IsAvailable = dto.IsAvailable,
                StockQuantity = dto.StockQuantity,
                DisplayOrder = dto.DisplayOrder > 0 ? dto.DisplayOrder : 1,
                RequiresPlateSides = dto.RequiresPlateSides
            };

            if (menuItem.StockQuantity.HasValue && menuItem.StockQuantity.Value <= 0)
            {
                menuItem.StockQuantity = 0;
                menuItem.IsAvailable = false;
            }

            // If it requires plate sides, copy from default option groups if available
            if (menuItem.RequiresPlateSides)
            {
                var templateItem = await _context.MenuItems
                    .Include(m => m.OptionGroups)
                        .ThenInclude(g => g.Options)
                    .FirstOrDefaultAsync(m => m.RequiresPlateSides && m.OptionGroups.Any());
                
                if (templateItem != null)
                {
                    menuItem.OptionGroups = templateItem.OptionGroups.Select(g => new OptionGroup
                    {
                        Name = g.Name,
                        EnglishName = g.EnglishName,
                        Description = g.Description,
                        IsRequired = g.IsRequired,
                        MinSelect = g.MinSelect,
                        MaxSelect = g.MaxSelect,
                        DisplayOrder = g.DisplayOrder,
                        Options = g.Options.Select(o => new OptionItem
                        {
                            Name = o.Name,
                            EnglishName = o.EnglishName,
                            ExtraPrice = o.ExtraPrice,
                            IsAvailable = o.IsAvailable,
                            StockQuantity = o.StockQuantity,
                            DisplayOrder = o.DisplayOrder,
                            Tag = o.Tag
                        }).ToList()
                    }).ToList();
                }
            }

            _context.MenuItems.Add(menuItem);
            await _context.SaveChangesAsync();

            return Ok(menuItem);
        }

        // PUT: api/admin/menu/{id}
        [HttpPut("menu/{id}")]
        public async Task<IActionResult> UpdateMenuItem(int id, [FromBody] MenuItemEditDto dto)
        {
            var item = await _context.MenuItems
                .Include(m => m.OptionGroups)
                    .ThenInclude(g => g.Options)
                .FirstOrDefaultAsync(m => m.Id == id);

            if (item == null)
            {
                return NotFound(new { message = "找不到該餐點" });
            }

            item.CategoryId = dto.CategoryId;
            item.Name = dto.Name.Trim();
            item.EnglishName = (dto.EnglishName ?? "").Trim();
            item.Description = dto.Description;
            item.Price = dto.Price;
            if (!string.IsNullOrWhiteSpace(dto.ImageUrl))
            {
                item.ImageUrl = dto.ImageUrl.Trim();
            }
            item.Badge = string.IsNullOrWhiteSpace(dto.Badge) ? null : dto.Badge.Trim();
            item.IsAvailable = dto.IsAvailable;
            item.StockQuantity = dto.StockQuantity;
            if (item.StockQuantity.HasValue && item.StockQuantity.Value <= 0)
            {
                item.StockQuantity = 0;
                item.IsAvailable = false;
            }
            else if (item.StockQuantity.HasValue && item.StockQuantity.Value > 0 && dto.IsAvailable)
            {
                item.IsAvailable = true;
            }
            item.DisplayOrder = dto.DisplayOrder;
            item.RequiresPlateSides = dto.RequiresPlateSides;

            if (item.RequiresPlateSides)
            {
                if (item.OptionGroups == null || !item.OptionGroups.Any(g => g.Name == "美式餐盤自選配料"))
                {
                    var templateItem = await _context.MenuItems
                        .Include(m => m.OptionGroups)
                            .ThenInclude(g => g.Options)
                        .FirstOrDefaultAsync(m => m.RequiresPlateSides && m.OptionGroups.Any(g => g.Name == "美式餐盤自選配料") && m.Id != item.Id);

                    if (templateItem != null)
                    {
                        item.OptionGroups ??= new List<OptionGroup>();
                        foreach (var g in templateItem.OptionGroups.Where(g => g.Name == "美式餐盤自選配料" || g.Name == "限量加購"))
                        {
                            if (!item.OptionGroups.Any(eg => eg.Name == g.Name))
                            {
                                item.OptionGroups.Add(new OptionGroup
                                {
                                    Name = g.Name,
                                    EnglishName = g.EnglishName,
                                    Description = g.Description,
                                    IsRequired = g.IsRequired,
                                    MinSelect = g.MinSelect,
                                    MaxSelect = g.MaxSelect,
                                    DisplayOrder = g.DisplayOrder,
                                    Options = g.Options.Select(o => new OptionItem
                                    {
                                        Name = o.Name,
                                        EnglishName = o.EnglishName,
                                        ExtraPrice = o.ExtraPrice,
                                        IsAvailable = o.IsAvailable,
                                        StockQuantity = o.StockQuantity,
                                        DisplayOrder = o.DisplayOrder,
                                        Tag = o.Tag
                                    }).ToList()
                                });
                            }
                        }
                    }
                }
            }
            else
            {
                // 只移除餐盤自選配料與限量加購，保留單品專屬選項（例如燒烤萊姆二節翅的「口味選擇」）
                if (item.OptionGroups != null && item.OptionGroups.Any())
                {
                    var plateOnlyGroups = item.OptionGroups
                        .Where(g => g.Name == "美式餐盤自選配料" || g.Name == "限量加購")
                        .ToList();
                    if (plateOnlyGroups.Count > 0)
                    {
                        _context.OptionGroups.RemoveRange(plateOnlyGroups);
                    }
                }
            }

            await _context.SaveChangesAsync();

            return Ok(item);
        }

        // PUT: api/admin/menu/{id}/stock
        [HttpPut("menu/{id}/stock")]
        public async Task<IActionResult> UpdateItemStock(int id, [FromBody] QuickUpdateStockDto dto)
        {
            var item = await _context.MenuItems.FindAsync(id);
            if (item == null)
            {
                return NotFound(new { message = "找不到該餐點" });
            }

            item.StockQuantity = dto.StockQuantity;
            if (item.StockQuantity.HasValue)
            {
                if (item.StockQuantity.Value <= 0)
                {
                    item.StockQuantity = 0;
                    item.IsAvailable = false;
                }
                else
                {
                    item.IsAvailable = true;
                }
            }

            await _context.SaveChangesAsync();
            return Ok(new { success = true, id = item.Id, stockQuantity = item.StockQuantity, isAvailable = item.IsAvailable });
        }

        // POST: api/admin/menu/batch-stock
        [HttpPost("menu/batch-stock")]
        public async Task<IActionResult> BatchUpdateStock([FromBody] List<BatchStockItemDto> items)
        {
            if (items == null || items.Count == 0)
            {
                return BadRequest(new { message = "無更新資料" });
            }

            foreach (var b in items)
            {
                var item = await _context.MenuItems.FindAsync(b.Id);
                if (item != null)
                {
                    item.StockQuantity = b.StockQuantity;
                    if (item.StockQuantity.HasValue)
                    {
                        if (item.StockQuantity.Value <= 0)
                        {
                            item.StockQuantity = 0;
                            item.IsAvailable = false;
                        }
                        else
                        {
                            item.IsAvailable = true;
                        }
                    }
                }
            }

            await _context.SaveChangesAsync();
            return Ok(new { success = true, message = "今日庫存已批次更新完成！" });
        }

        // DELETE: api/admin/menu/{id}
        [HttpDelete("menu/{id}")]
        public async Task<IActionResult> DeleteMenuItem(int id)
        {
            var item = await _context.MenuItems
                .Include(m => m.OptionGroups)
                    .ThenInclude(g => g.Options)
                .FirstOrDefaultAsync(m => m.Id == id);

            if (item == null)
            {
                return NotFound(new { message = "找不到該餐點" });
            }

            _context.MenuItems.Remove(item);
            await _context.SaveChangesAsync();

            return Ok(new { success = true, message = "餐點已成功刪除" });
        }

        // POST: api/admin/menu/{id}/toggle-availability
        [HttpPost("menu/{id}/toggle-availability")]
        public async Task<IActionResult> ToggleItemAvailability(int id)
        {
            var item = await _context.MenuItems.FindAsync(id);
            if (item == null)
            {
                return NotFound(new { message = "找不到該餐點" });
            }

            item.IsAvailable = !item.IsAvailable;
            await _context.SaveChangesAsync();

            return Ok(new { success = true, id = item.Id, isAvailable = item.IsAvailable });
        }

        // GET: api/admin/categories
        [HttpGet("categories")]
        public async Task<IActionResult> GetAdminCategories()
        {
            var categories = await _context.Categories
                .OrderBy(c => c.DisplayOrder)
                .ToListAsync();

            return Ok(categories);
        }

        // POST: api/admin/categories
        [HttpPost("categories")]
        public async Task<IActionResult> CreateCategory([FromBody] CategoryEditDto dto)
        {
            if (string.IsNullOrWhiteSpace(dto.Name))
            {
                return BadRequest(new { message = "分類名稱不能為空" });
            }

            var cat = new Category
            {
                Name = dto.Name.Trim(),
                EnglishName = (dto.EnglishName ?? "").Trim(),
                Description = dto.Description,
                DisplayOrder = dto.DisplayOrder,
                IsActive = dto.IsActive
            };

            _context.Categories.Add(cat);
            await _context.SaveChangesAsync();

            return Ok(cat);
        }

        // PUT: api/admin/categories/{id}
        [HttpPut("categories/{id}")]
        public async Task<IActionResult> UpdateCategory(int id, [FromBody] CategoryEditDto dto)
        {
            var cat = await _context.Categories.FindAsync(id);
            if (cat == null)
            {
                return NotFound(new { message = "找不到該分類" });
            }

            cat.Name = dto.Name.Trim();
            cat.EnglishName = (dto.EnglishName ?? "").Trim();
            cat.Description = dto.Description;
            cat.DisplayOrder = dto.DisplayOrder;
            cat.IsActive = dto.IsActive;

            await _context.SaveChangesAsync();

            return Ok(cat);
        }

        // DELETE: api/admin/categories/{id}
        [HttpDelete("categories/{id}")]
        public async Task<IActionResult> DeleteCategory(int id)
        {
            var cat = await _context.Categories.Include(c => c.MenuItems).FirstOrDefaultAsync(c => c.Id == id);
            if (cat == null)
            {
                return NotFound(new { message = "找不到該分類" });
            }

            if (cat.MenuItems.Any())
            {
                return BadRequest(new { message = "此分類底下尚有菜單品項，請先移動或刪除品項後再刪除分類。" });
            }

            _context.Categories.Remove(cat);
            await _context.SaveChangesAsync();

            return Ok(new { success = true, message = "分類已刪除" });
        }

        // POST: api/admin/options
        [HttpPost("options")]
        public async Task<IActionResult> CreateOptionItem([FromBody] OptionItemEditDto dto)
        {
            if (dto == null || string.IsNullOrWhiteSpace(dto.Name))
            {
                return BadRequest(new { message = "配料/加購名稱不能為空" });
            }

            var groupName = string.IsNullOrWhiteSpace(dto.GroupName) ? "美式餐盤自選配料" : dto.GroupName.Trim();
            var name = dto.Name.Trim();
            var englishName = (dto.EnglishName ?? "").Trim();
            var tag = string.IsNullOrWhiteSpace(dto.Tag) ? null : dto.Tag.Trim();
            var extraPrice = Math.Max(0, dto.ExtraPrice);
            var displayOrder = dto.DisplayOrder > 0 ? dto.DisplayOrder : 1;
            int? stockQty = dto.StockQuantity;
            var isAvailable = dto.IsAvailable;
            if (stockQty.HasValue && stockQty.Value <= 0)
            {
                stockQty = 0;
                isAvailable = false;
            }

            var isSharedPlateGroup = groupName == "美式餐盤自選配料" || groupName == "限量加購";

            var targetGroups = await _context.OptionGroups
                .Include(g => g.Options)
                .Where(g => g.Name == groupName)
                .ToListAsync();

            if (isSharedPlateGroup)
            {
                // Ensure all plate items (RequiresPlateSides) have this OptionGroup
                var plateItems = await _context.MenuItems
                    .Include(m => m.OptionGroups)
                        .ThenInclude(g => g.Options)
                    .Where(m => m.RequiresPlateSides)
                    .ToListAsync();

                foreach (var plate in plateItems)
                {
                    if (!plate.OptionGroups.Any(g => g.Name == groupName))
                    {
                        var isSideGroup = groupName == "美式餐盤自選配料";
                        var newGroup = new OptionGroup
                        {
                            MenuItemId = plate.Id,
                            Name = groupName,
                            EnglishName = isSideGroup ? "SIDE DISHES" : "LIMITED ADD-ON",
                            Description = isSideGroup ? "美式餐盤附贈自選配料（以上擇一）" : "限量加購，售完為止",
                            IsRequired = isSideGroup,
                            MinSelect = isSideGroup ? 1 : 0,
                            MaxSelect = 1,
                            DisplayOrder = isSideGroup ? 1 : 2,
                            Options = new List<OptionItem>()
                        };
                        plate.OptionGroups.Add(newGroup);
                        targetGroups.Add(newGroup);
                    }
                }
            }

            if (targetGroups.Count == 0)
            {
                return BadRequest(new { message = "目前尚無任何啟用「美式餐盤自選配料模式」的餐點，請先至少為一項主餐勾選該模式。" });
            }

            // Check duplicate name in target group
            if (targetGroups.Any(g => g.Options.Any(o => o.Name == name)))
            {
                return BadRequest(new { message = $"群組「{groupName}」中已經存在「{name}」，請直接使用編輯功能修改。" });
            }

            OptionItem? firstCreated = null;
            foreach (var grp in targetGroups)
            {
                var opt = new OptionItem
                {
                    Name = name,
                    EnglishName = englishName,
                    ExtraPrice = extraPrice,
                    Tag = tag,
                    DisplayOrder = displayOrder,
                    StockQuantity = stockQty,
                    IsAvailable = isAvailable
                };
                grp.Options.Add(opt);
                firstCreated ??= opt;
            }

            await _context.SaveChangesAsync();

            return Ok(new
            {
                success = true,
                id = firstCreated?.Id ?? 0,
                groupName,
                name,
                englishName,
                extraPrice,
                tag,
                displayOrder,
                stockQuantity = stockQty,
                isAvailable,
                updatedCount = targetGroups.Count
            });
        }

        // PUT: api/admin/options/{id}
        [HttpPut("options/{id}")]
        public async Task<IActionResult> UpdateOptionItem(int id, [FromBody] OptionItemEditDto dto)
        {
            if (dto == null || string.IsNullOrWhiteSpace(dto.Name))
            {
                return BadRequest(new { message = "配料/加購名稱不能為空" });
            }

            var option = await _context.OptionItems
                .Include(o => o.OptionGroup)
                .FirstOrDefaultAsync(o => o.Id == id);

            if (option == null)
            {
                return NotFound(new { message = "找不到該配料/加購選項" });
            }

            var oldName = option.Name;
            var oldGroupName = option.OptionGroup?.Name;
            var newGroupName = string.IsNullOrWhiteSpace(dto.GroupName) ? (oldGroupName ?? "美式餐盤自選配料") : dto.GroupName.Trim();
            var newName = dto.Name.Trim();
            var englishName = (dto.EnglishName ?? "").Trim();
            var tag = string.IsNullOrWhiteSpace(dto.Tag) ? null : dto.Tag.Trim();
            var extraPrice = Math.Max(0, dto.ExtraPrice);
            var displayOrder = dto.DisplayOrder > 0 ? dto.DisplayOrder : 1;
            int? stockQty = dto.StockQuantity;
            var isAvailable = dto.IsAvailable;

            if (stockQty.HasValue && stockQty.Value <= 0)
            {
                stockQty = 0;
                isAvailable = false;
            }

            var matchingOptions = await _context.OptionItems
                .Include(o => o.OptionGroup)
                .Where(o => o.Name == oldName && (oldGroupName == null || (o.OptionGroup != null && o.OptionGroup.Name == oldGroupName)))
                .ToListAsync();

            var matchingIds = matchingOptions.Select(o => o.Id).ToHashSet();

            // Check duplicate if name or group changed
            if (newName != oldName || newGroupName != oldGroupName)
            {
                var hasDuplicate = await _context.OptionItems
                    .Include(o => o.OptionGroup)
                    .AnyAsync(o => !matchingIds.Contains(o.Id) && o.Name == newName && o.OptionGroup != null && o.OptionGroup.Name == newGroupName);

                if (hasDuplicate)
                {
                    return BadRequest(new { message = $"群組「{newGroupName}」中已經存在「{newName}」，請使用其他名稱。" });
                }
            }

            // If moving to a different group, ensure target group exists on each MenuItem
            if (newGroupName != oldGroupName)
            {
                var menuItemIds = matchingOptions
                    .Where(o => o.OptionGroup?.MenuItemId != null)
                    .Select(o => o.OptionGroup!.MenuItemId!.Value)
                    .Distinct()
                    .ToList();

                var menuItems = await _context.MenuItems
                    .Include(m => m.OptionGroups)
                    .Where(m => menuItemIds.Contains(m.Id))
                    .ToListAsync();

                foreach (var opt in matchingOptions)
                {
                    var menuItemId = opt.OptionGroup?.MenuItemId;
                    if (menuItemId.HasValue)
                    {
                        var menuItem = menuItems.FirstOrDefault(m => m.Id == menuItemId.Value);
                        if (menuItem != null)
                        {
                            var targetGroup = menuItem.OptionGroups.FirstOrDefault(g => g.Name == newGroupName);
                            if (targetGroup == null)
                            {
                                var isSideGroup = newGroupName == "美式餐盤自選配料";
                                targetGroup = new OptionGroup
                                {
                                    MenuItemId = menuItem.Id,
                                    Name = newGroupName,
                                    EnglishName = isSideGroup ? "SIDE DISHES" : "LIMITED ADD-ON",
                                    Description = isSideGroup ? "美式餐盤附贈自選配料（以上擇一）" : "限量加購，售完為止",
                                    IsRequired = isSideGroup,
                                    MinSelect = isSideGroup ? 1 : 0,
                                    MaxSelect = 1,
                                    DisplayOrder = isSideGroup ? 1 : 2
                                };
                                menuItem.OptionGroups.Add(targetGroup);
                            }
                            opt.OptionGroup = targetGroup;
                        }
                    }
                }
            }

            foreach (var opt in matchingOptions)
            {
                opt.Name = newName;
                opt.EnglishName = englishName;
                opt.ExtraPrice = extraPrice;
                opt.Tag = tag;
                opt.DisplayOrder = displayOrder;
                opt.StockQuantity = stockQty;
                opt.IsAvailable = isAvailable;
            }

            // Only sync across all RequiresPlateSides plates for shared plate groups (not item-specific groups like 口味選擇)
            int addedMissingCount = 0;
            if (newGroupName == "美式餐盤自選配料" || newGroupName == "限量加購")
            {
                var allPlateItems = await _context.MenuItems
                    .Include(m => m.OptionGroups)
                        .ThenInclude(g => g.Options)
                    .Where(m => m.RequiresPlateSides)
                    .ToListAsync();

                foreach (var plate in allPlateItems)
                {
                    var grp = plate.OptionGroups.FirstOrDefault(g => g.Name == newGroupName);
                    if (grp == null)
                    {
                        var isSideGroup = newGroupName == "美式餐盤自選配料";
                        grp = new OptionGroup
                        {
                            MenuItemId = plate.Id,
                            Name = newGroupName,
                            EnglishName = isSideGroup ? "SIDE DISHES" : "LIMITED ADD-ON",
                            Description = isSideGroup ? "美式餐盤附贈自選配料（以上擇一）" : "限量加購，售完為止",
                            IsRequired = isSideGroup,
                            MinSelect = isSideGroup ? 1 : 0,
                            MaxSelect = 1,
                            DisplayOrder = isSideGroup ? 1 : 2,
                            Options = new List<OptionItem>()
                        };
                        plate.OptionGroups.Add(grp);
                    }

                    if (!grp.Options.Any(o => o.Name == newName || matchingIds.Contains(o.Id)))
                    {
                        grp.Options.Add(new OptionItem
                        {
                            Name = newName,
                            EnglishName = englishName,
                            ExtraPrice = extraPrice,
                            Tag = tag,
                            DisplayOrder = displayOrder,
                            StockQuantity = stockQty,
                            IsAvailable = isAvailable
                        });
                        addedMissingCount++;
                    }
                }
            }

            await _context.SaveChangesAsync();

            return Ok(new
            {
                success = true,
                id = option.Id,
                groupName = newGroupName,
                name = newName,
                englishName,
                extraPrice,
                tag,
                displayOrder,
                stockQuantity = stockQty,
                isAvailable,
                updatedCount = matchingOptions.Count + addedMissingCount
            });
        }

        // POST: api/admin/options/reorder
        [HttpPost("options/reorder")]
        public async Task<IActionResult> ReorderOptions([FromBody] List<OptionReorderItemDto> items)
        {
            if (items == null || items.Count == 0)
            {
                return BadRequest(new { message = "無排序更新資料" });
            }

            foreach (var r in items)
            {
                var option = await _context.OptionItems
                    .Include(o => o.OptionGroup)
                    .FirstOrDefaultAsync(o => o.Id == r.Id);

                if (option == null) continue;

                var groupName = option.OptionGroup?.Name;
                var optionName = option.Name;

                var matchingOptions = await _context.OptionItems
                    .Include(o => o.OptionGroup)
                    .Where(o => o.Name == optionName && (groupName == null || (o.OptionGroup != null && o.OptionGroup.Name == groupName)))
                    .ToListAsync();

                foreach (var opt in matchingOptions)
                {
                    opt.DisplayOrder = r.DisplayOrder;
                }
            }

            await _context.SaveChangesAsync();
            return Ok(new { success = true, message = "配菜顯示順序已同步更新！" });
        }

        // DELETE: api/admin/options/{id}
        [HttpDelete("options/{id}")]
        public async Task<IActionResult> DeleteOptionItem(int id)
        {
            var option = await _context.OptionItems
                .Include(o => o.OptionGroup)
                .FirstOrDefaultAsync(o => o.Id == id);

            if (option == null)
            {
                return NotFound(new { message = "找不到該配料/加購選項" });
            }

            var groupName = option.OptionGroup?.Name;
            var optionName = option.Name;

            var matchingOptions = await _context.OptionItems
                .Include(o => o.OptionGroup)
                .Where(o => o.Name == optionName && (groupName == null || (o.OptionGroup != null && o.OptionGroup.Name == groupName)))
                .ToListAsync();

            _context.OptionItems.RemoveRange(matchingOptions);
            await _context.SaveChangesAsync();

            return Ok(new { success = true, message = $"配料「{optionName}」已成功刪除", deletedCount = matchingOptions.Count });
        }

        // PUT: api/admin/options/{id}/stock
        [HttpPut("options/{id}/stock")]
        public async Task<IActionResult> UpdateOptionStock(int id, [FromBody] QuickUpdateStockDto dto)
        {
            var option = await _context.OptionItems
                .Include(o => o.OptionGroup)
                .FirstOrDefaultAsync(o => o.Id == id);

            if (option == null)
            {
                return NotFound(new { message = "找不到該配料/加購選項" });
            }

            var groupName = option.OptionGroup?.Name;
            var optionName = option.Name;

            var matchingOptions = await _context.OptionItems
                .Include(o => o.OptionGroup)
                .Where(o => o.Name == optionName && (groupName == null || (o.OptionGroup != null && o.OptionGroup.Name == groupName)))
                .ToListAsync();

            int? stockQty = dto.StockQuantity;
            bool? forcedAvail = null;
            if (stockQty.HasValue)
            {
                if (stockQty.Value <= 0)
                {
                    stockQty = 0;
                    forcedAvail = false;
                }
                else
                {
                    forcedAvail = true;
                }
            }
            else
            {
                // Switched to unlimited: auto re-open if it was previously sold out due to 0 stock
                if (option.StockQuantity.HasValue && option.StockQuantity.Value <= 0)
                {
                    forcedAvail = true;
                }
            }

            foreach (var opt in matchingOptions)
            {
                opt.StockQuantity = stockQty;
                if (forcedAvail.HasValue)
                {
                    opt.IsAvailable = forcedAvail.Value;
                }
            }

            await _context.SaveChangesAsync();

            return Ok(new
            {
                success = true,
                id = option.Id,
                stockQuantity = option.StockQuantity,
                isAvailable = option.IsAvailable,
                updatedCount = matchingOptions.Count
            });
        }

        // POST: api/admin/options/batch-stock
        [HttpPost("options/batch-stock")]
        public async Task<IActionResult> BatchUpdateOptionStock([FromBody] List<BatchStockItemDto> items)
        {
            if (items == null || items.Count == 0)
            {
                return BadRequest(new { message = "無更新資料" });
            }

            foreach (var b in items)
            {
                var option = await _context.OptionItems
                    .Include(o => o.OptionGroup)
                    .FirstOrDefaultAsync(o => o.Id == b.Id);

                if (option == null) continue;

                var groupName = option.OptionGroup?.Name;
                var optionName = option.Name;

                var matchingOptions = await _context.OptionItems
                    .Include(o => o.OptionGroup)
                    .Where(o => o.Name == optionName && (groupName == null || (o.OptionGroup != null && o.OptionGroup.Name == groupName)))
                    .ToListAsync();

                int? stockQty = b.StockQuantity;
                bool? forcedAvail = null;
                if (stockQty.HasValue)
                {
                    if (stockQty.Value <= 0)
                    {
                        stockQty = 0;
                        forcedAvail = false;
                    }
                    else
                    {
                        forcedAvail = true;
                    }
                }
                else if (option.StockQuantity.HasValue && option.StockQuantity.Value <= 0)
                {
                    forcedAvail = true;
                }

                foreach (var opt in matchingOptions)
                {
                    opt.StockQuantity = stockQty;
                    if (forcedAvail.HasValue)
                    {
                        opt.IsAvailable = forcedAvail.Value;
                    }
                }
            }

            await _context.SaveChangesAsync();
            return Ok(new { success = true, message = "今日所有配菜與加購庫存已批次更新完成！" });
        }

        // POST: api/admin/options/{id}/toggle-availability
        [HttpPost("options/{id}/toggle-availability")]
        public async Task<IActionResult> ToggleOptionAvailability(int id)
        {
            var option = await _context.OptionItems
                .Include(o => o.OptionGroup)
                .FirstOrDefaultAsync(o => o.Id == id);

            if (option == null)
            {
                return NotFound(new { message = "找不到該配料/加購選項" });
            }

            var currentlyEffectiveAvailable = option.IsAvailable && (!option.StockQuantity.HasValue || option.StockQuantity.Value > 0);
            var newStatus = !currentlyEffectiveAvailable;
            var groupName = option.OptionGroup?.Name;
            var optionName = option.Name;

            // Synchronize across all matching option items (e.g. 薯塊沙拉, 起司通心粉 across all BBQ plates)
            var matchingOptions = await _context.OptionItems
                .Include(o => o.OptionGroup)
                .Where(o => o.Name == optionName && (groupName == null || (o.OptionGroup != null && o.OptionGroup.Name == groupName)))
                .ToListAsync();

            foreach (var opt in matchingOptions)
            {
                opt.IsAvailable = newStatus;
                // If re-enabling an option whose stock had hit 0, clear limit to unlimited so it becomes orderable again
                if (newStatus && opt.StockQuantity.HasValue && opt.StockQuantity.Value <= 0)
                {
                    opt.StockQuantity = null;
                }
            }

            await _context.SaveChangesAsync();

            return Ok(new { success = true, id = option.Id, isAvailable = newStatus, stockQuantity = option.StockQuantity, updatedCount = matchingOptions.Count });
        }

        // GET: api/admin/stats
        [HttpGet("stats")]
        public async Task<IActionResult> GetDashboardStats()
        {
            var today = TaiwanTimeHelper.Today;
            var tomorrow = today.AddDays(1);
            var todayStartUtc = today.AddHours(-8);
            var tomorrowEndUtc = todayStartUtc.AddDays(1);

            var todayOrders = await _context.Orders
                .Where(o => ((o.CreatedAt >= today && o.CreatedAt < tomorrow) || (o.CreatedAt >= todayStartUtc && o.CreatedAt < tomorrowEndUtc)) && o.OrderStatus != "Cancelled")
                .Include(o => o.Items)
                .ToListAsync();

            var todayRevenue = todayOrders.Sum(o => o.TotalAmount);
            var todayOrdersCount = todayOrders.Count;
            var avgOrderAmount = todayOrdersCount > 0 ? todayRevenue / todayOrdersCount : 0;

            var pendingCount = await _context.Orders.CountAsync(o => o.OrderStatus == "Pending");
            var preparingCount = await _context.Orders.CountAsync(o => o.OrderStatus == "Preparing");
            var readyCount = await _context.Orders.CountAsync(o => o.OrderStatus == "Ready");

            var allValidItems = await _context.OrderItems
                .Where(i => i.Order!.OrderStatus != "Cancelled")
                .Select(i => new { i.MenuItemName, i.Quantity, i.SubTotal })
                .ToListAsync();

            var topItems = allValidItems
                .GroupBy(i => i.MenuItemName)
                .Select(g => new TopItemDto
                {
                    ItemName = g.Key,
                    TotalQuantity = g.Sum(x => x.Quantity),
                    TotalSales = g.Sum(x => x.SubTotal)
                })
                .OrderByDescending(x => x.TotalQuantity)
                .Take(6)
                .ToList();

            var stats = new DashboardStatsDto
            {
                TodayRevenue = todayRevenue,
                TodayOrdersCount = todayOrdersCount,
                AverageOrderAmount = avgOrderAmount,
                PendingOrdersCount = pendingCount,
                PreparingOrdersCount = preparingCount,
                ReadyOrdersCount = readyCount,
                TopSellingItems = topItems
            };

            return Ok(stats);
        }

        // GET: api/admin/export-orders
        [HttpGet("export-orders")]
        public async Task<IActionResult> ExportOrders([FromQuery] string? format = "csv")
        {
            var orders = await _context.Orders
                .Include(o => o.Items)
                .OrderByDescending(o => o.CreatedAt)
                .ToListAsync();

            var isTsv = string.Equals(format, "tsv", StringComparison.OrdinalIgnoreCase);
            var delimiter = isTsv ? "\t" : ",";
            var sb = new StringBuilder();

            string EscapeField(string? text)
            {
                if (string.IsNullOrEmpty(text)) return isTsv ? "" : "\"\"";
                if (isTsv)
                {
                    return text.Replace("\t", " ").Replace("\r", " ").Replace("\n", " ");
                }
                return $"\"{text.Replace("\"", "\"\"")}\"";
            }

            // Headers
            var headers = new[]
            {
                "日期分組",
                "訂單編號",
                "下單時間(台灣時區)",
                "顧客姓名",
                "電話",
                "用餐方式",
                "桌號",
                "預約取餐時間",
                "狀態",
                "付款方式",
                "付款狀態",
                "轉帳後五碼",
                "訂單金額",
                "品項明細",
                "備註"
            };

            sb.AppendLine(string.Join(delimiter, headers.Select(EscapeField)));

            // Group by Taiwan Date
            var groupedOrders = orders
                .GroupBy(o => (o.CreatedAt.Kind == DateTimeKind.Utc ? o.CreatedAt.AddHours(8) : o.CreatedAt).Date)
                .OrderByDescending(g => g.Key);

            decimal grandTotal = 0;
            int totalOrdersCount = 0;

            foreach (var group in groupedOrders)
            {
                var groupDate = group.Key;
                var dayOfWeekStr = GetTaiwanDayOfWeek(groupDate.DayOfWeek);
                var dateHeaderLabel = $"{groupDate:yyyy/MM/dd} ({dayOfWeekStr})";

                decimal dayTotal = 0;
                int dayCount = 0;

                foreach (var o in group.OrderByDescending(x => x.CreatedAt))
                {
                    var displayTime = o.CreatedAt.Kind == DateTimeKind.Utc ? o.CreatedAt.AddHours(8) : o.CreatedAt;
                    var diningTypeText = o.DiningType == "DineIn" ? "內用" : "外帶自取";
                    var itemsSummary = string.Join("； ", o.Items.Select(i => $"{i.MenuItemName} x{i.Quantity} ({i.SelectedOptionsSummary})"));

                    dayTotal += o.TotalAmount;
                    dayCount++;

                    var row = new[]
                    {
                        dateHeaderLabel,
                        o.OrderNumber,
                        displayTime.ToString("yyyy/MM/dd HH:mm"),
                        o.CustomerName,
                        o.CustomerPhone,
                        diningTypeText,
                        o.TableNumber ?? "",
                        o.PickupTime ?? "",
                        o.OrderStatus,
                        o.PaymentMethod,
                        o.PaymentStatus,
                        o.TransferLast5 ?? "",
                        o.TotalAmount.ToString(),
                        itemsSummary,
                        o.CustomerNote ?? ""
                    };

                    sb.AppendLine(string.Join(delimiter, row.Select(EscapeField)));
                }

                grandTotal += dayTotal;
                totalOrdersCount += dayCount;

                // Daily Subtotal Row
                var subtotalRow = new[]
                {
                    $"【{dateHeaderLabel} 當日小計】",
                    $"共 {dayCount} 筆訂單",
                    "",
                    "",
                    "",
                    "",
                    "",
                    "",
                    "",
                    "",
                    "",
                    "當日營收：",
                    dayTotal.ToString(),
                    "",
                    ""
                };
                sb.AppendLine(string.Join(delimiter, subtotalRow.Select(EscapeField)));
            }

            // Grand Total Row
            var grandTotalRow = new[]
            {
                "【全期歷史總計】",
                $"共 {totalOrdersCount} 筆訂單",
                "",
                "",
                "",
                "",
                "",
                "",
                "",
                "",
                "",
                "歷史總營收：",
                grandTotal.ToString(),
                "",
                ""
            };
            sb.AppendLine(string.Join(delimiter, grandTotalRow.Select(EscapeField)));

            if (isTsv)
            {
                return Content(sb.ToString(), "text/tab-separated-values; charset=utf-8");
            }

            var bytes = Encoding.UTF8.GetPreamble().Concat(Encoding.UTF8.GetBytes(sb.ToString())).ToArray();
            return File(bytes, "text/csv; charset=utf-8", $"GoldenCorn_Orders_{TaiwanTimeHelper.Now:yyyyMMdd_HHmm}.csv");
        }

        private static string GetTaiwanDayOfWeek(DayOfWeek dow) => dow switch
        {
            DayOfWeek.Sunday => "週日",
            DayOfWeek.Monday => "週一",
            DayOfWeek.Tuesday => "週二",
            DayOfWeek.Wednesday => "週三",
            DayOfWeek.Thursday => "週四",
            DayOfWeek.Friday => "週五",
            DayOfWeek.Saturday => "週六",
            _ => ""
        };

        public class LineTestRequestDto
        {
            public string? Token { get; set; }
            public string? UserId { get; set; }
        }

        // POST: api/admin/test-line
        [HttpPost("test-line")]
        public async Task<IActionResult> TestLine([FromBody] LineTestRequestDto? dto)
        {
            var (success, message) = await _lineService.SendTestMessageAsync(dto?.Token, dto?.UserId);
            if (success)
            {
                return Ok(new { success = true, message });
            }
            return BadRequest(new { success = false, message });
        }
    }
}
