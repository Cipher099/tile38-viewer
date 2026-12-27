using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using Microsoft.Extensions.Configuration;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Logging;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using StackExchange.Redis;
using tile38_viewer.Models;

namespace tile38_viewer.Controllers
{
    public class HomeController : Controller
    {
        private readonly IHubContext<tile38_viewer.Hubs.MovementHub> _hubContext;
        public IConfiguration _configuration { get; }
        private readonly ILogger _logger;
        private readonly IHostingEnvironment _environment;

        // Controllers are created per request, so the lock guarding appsettings.json is shared.
        private static readonly object _appSettingsLock = new object();

        public HomeController(IConfiguration configuration, ILogger<HomeController> logger, IHubContext<tile38_viewer.Hubs.MovementHub> hubContext, IHostingEnvironment environment){
            _hubContext = hubContext;
            _hubContext.Clients.All.SendAsync("emitGeoJSON", "Hello from Home Controller");

            _configuration = configuration;
            _logger = logger;
            _environment = environment;

            _logger.LogDebug("Hello from HomeController");
        }

        public IActionResult Index()
        {
            // _logger.LogInformation(geofencesJSON);
            return View(_configuration.GetSection(MapViewSettings.SectionName).Get<MapViewSettings>() ?? new MapViewSettings());
        }

        public JsonResult Settings()
        {
            int refreshInterval = int.Parse(_configuration["RefreshInterval"]);
            bool useWebSocketsForMovementUpdates = bool.Parse(_configuration["useWebSocketsForMovementUpdates"]);
            return new JsonResult (new {
                refreshInterval = refreshInterval,
                useWebSocketsForMovementUpdates = useWebSocketsForMovementUpdates
            });
        }

        // Saves the default map view to appsettings.json, so it applies to everyone using this viewer.
        [HttpPost]
        public IActionResult MapView([FromBody] MapViewSettings mapView)
        {
            if(mapView == null || !ModelState.IsValid || !mapView.IsValid){
                return BadRequest(new {message = $"Latitude must be -90 to 90, longitude -180 to 180 and zoom a whole number from 0 to {MapViewSettings.MaxZoom}."});
            }

            try{
                lock(_appSettingsLock){
                    string path = Path.Combine(_environment.ContentRootPath, "appsettings.json");
                    JObject appSettings = JObject.Parse(System.IO.File.ReadAllText(path));
                    appSettings[MapViewSettings.SectionName] = JObject.FromObject(mapView);
                    System.IO.File.WriteAllText(path, appSettings.ToString(Formatting.Indented) + Environment.NewLine);

                    // Apply now rather than waiting for the file watcher.
                    (_configuration as IConfigurationRoot)?.Reload();
                }
                return new JsonResult(mapView);
            } catch(Exception ex){
                string message = "Unable to save the map view to appsettings.json";
                _logger.LogError(0, ex, message);
                return StatusCode(500, new {message = message});
            }
        }

        public IActionResult Privacy()
        {
            return View();
        }

        [ResponseCache(Duration = 0, Location = ResponseCacheLocation.None, NoStore = true)]
        public IActionResult Error()
        {
            return View(new ErrorViewModel { RequestId = Activity.Current?.Id ?? HttpContext.TraceIdentifier });
        }
    }
}
