using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using GoldenCornOrder.Data;
using GoldenCornOrder.Models;

namespace GoldenCornOrder.Controllers
{
    [ApiController]
    [Route("api/settings")]
    public class SettingsApiController : ControllerBase
    {
        private readonly AppDbContext _context;

        public SettingsApiController(AppDbContext context)
        {
            _context = context;
        }

        // GET: api/settings
        [HttpGet]
        public async Task<IActionResult> GetSettings()
        {
            var settings = await _context.StoreSettings.ToListAsync();
            var dict = settings.ToDictionary(s => s.Key, s => s.Value);

            var manualOpen = !dict.TryGetValue("IsOpen", out var isOpenVal) || isOpenVal != "false";
            var isLiveOpen = manualOpen && TaiwanTimeHelper.IsLiveBusinessHours;
            dict["IsLiveOpen"] = isLiveOpen ? "true" : "false";
            dict["CurrentTaiwanTime"] = TaiwanTimeHelper.Now.ToString("yyyy-MM-dd HH:mm");

            // 保護敏感金鑰，不將光貿 AppKey 明碼傳給公開前台
            var hasEnvKey = !string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("AMEGO_APP_KEY"));
            var hasDbKey = dict.TryGetValue("AmegoAppKey", out var dbKey) && !string.IsNullOrWhiteSpace(dbKey);
            dict["AmegoAppKeyConfigured"] = (hasEnvKey || hasDbKey) ? "true" : "false";
            dict.Remove("AmegoAppKey");
            dict.Remove("LineChannelAccessToken");

            return Ok(dict);
        }

        // POST: api/settings
        [HttpPost]
        public async Task<IActionResult> UpdateSettings([FromBody] Dictionary<string, string> updates)
        {
            if (updates == null || !updates.Any())
            {
                return BadRequest(new { message = "沒有提供更新設定" });
            }

            foreach (var kvp in updates)
            {
                // 保護 LINE 金鑰、管理員 ID 與光貿 AppKey：若傳入為空白則保留原值，絕不被空字串清空
                if ((kvp.Key == "LineChannelAccessToken" || kvp.Key == "LineAdminUserId" || kvp.Key == "AmegoAppKey") && string.IsNullOrWhiteSpace(kvp.Value))
                {
                    continue;
                }

                var setting = await _context.StoreSettings.FirstOrDefaultAsync(s => s.Key == kvp.Key);
                if (setting != null)
                {
                    setting.Value = kvp.Value;
                    setting.UpdatedAt = TaiwanTimeHelper.Now;
                }
                else
                {
                    _context.StoreSettings.Add(new StoreSetting
                    {
                        Key = kvp.Key,
                        Value = kvp.Value,
                        UpdatedAt = TaiwanTimeHelper.Now
                    });
                }
            }

            await _context.SaveChangesAsync();
            return Ok(new { success = true, message = "設定儲存成功" });
        }
    }
}
