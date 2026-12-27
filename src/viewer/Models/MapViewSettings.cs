using Newtonsoft.Json;

namespace tile38_viewer.Models
{
    // The map position shown when the viewer opens: the "MapView" section of appsettings.json.
    public class MapViewSettings
    {
        public const string SectionName = "MapView";
        public const int MaxZoom = 18; // Highest zoom level of the map's tile layer

        [JsonProperty(Required = Required.Always)]
        public double Latitude { get; set; } = -33.923413;

        [JsonProperty(Required = Required.Always)]
        public double Longitude { get; set; } = 18.427477;

        [JsonProperty(Required = Required.Always)]
        public int Zoom { get; set; } = 17;

        // Written so that NaN is rejected too.
        [JsonIgnore]
        public bool IsValid =>
            Latitude >= -90 && Latitude <= 90
            && Longitude >= -180 && Longitude <= 180
            && Zoom >= 0 && Zoom <= MaxZoom;
    }
}
