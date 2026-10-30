# Columbia County Public Transportation GTFS

GTFS feed for [Columbia County Public Transportation](https://publictransportation.columbiacountyny.com/) in New York:

- Hudson-Greenport Shopping Shuttle
- Hudson-Albany Commuter Shuttle
- Chatham-Hudson Bus Route

The feed is `columbia_county_gtfs.zip`, published at:

```
https://raw.githubusercontent.com/columbia-county-ny-transit/gtfs-generator/main/columbia_county_gtfs.zip
```

Apps and live trackers download it from that URL, so keep the file name and location.

## How to edit the feed

1. Open the feed in the editor: [edit.gtfs.zone](https://edit.gtfs.zone/#load=https://raw.githubusercontent.com/columbia-county-ny-transit/gtfs-generator/main/columbia_county_gtfs.zip)
2. Make changes, then export the feed as a ZIP
3. On GitHub, upload the exported file as `columbia_county_gtfs.zip`, replacing the existing one

Every change to the ZIP is checked by the [MobilityData GTFS validator](https://github.com/MobilityData/gtfs-validator). The result is in the repository's Actions tab, and the run fails if the feed has errors.

## Fares

Fares use GTFS Fares v2. They follow the 2022 rate sheet (Ed. 1/12/22) unless noted:

- Shopping Shuttle: $1.00 each ride
- Albany Commuter: cash fares between Hudson, Greenport, Columbiaville, Kinderhook, Valatie and Albany. Each stop belongs to one of those areas in `stop_areas.txt`. Stottville and Schodack are not on the rate sheet and have no fare.
- Chatham-Hudson: $1.00 per boarding since April 1, 2026 (from the June 2025 brochure)

The 10-trip commuter tickets (Hudson $40, Columbiaville $38, Kinderhook $36 to Albany) are not in the feed.

## Not yet modelled

The Wednesday/Thursday bus is not in the feed. Stops it serves:

- Ancramdale (42.017891, -73.591014)
- Veterans on S/R 22 (41.953814, -73.509832)
- Farm Rd. (42.107812, -73.544388)
- Greenport Area Stores
- Livingston Trailer Park
- Whittiers (S/R 66)
- Dutch Village Trailer Park

Open questions:

- Which buses run on holidays? The feed currently removes all service on US federal holidays and Easter.
- GPS from October 2026 has the Albany Commuter C (AM) southbound running 5 to 13 minutes early and B (PM) southbound 7 to 10 minutes late. The feed keeps the published times.

## Sources

- Shopping Shuttle: brochure effective March 9, 2023
- Hudson-Albany Commuter Shuttle: brochure effective May 20, 2019. Southbound in Hudson, the feed uses the N 7th & Columbia and N 3rd & Columbia stops; the brochure lists 7th & Warren and 3rd & Warren.
- Chatham-Hudson: brochure effective June 2025. 5th & Warren and Columbia Memorial Health are not in the brochure, so their times are estimated (`timepoint=0`).

## Contact

Columbia County Public Transportation:

- Phone: 518-672-4901
- Website: [https://publictransportation.columbiacountyny.com](https://publictransportation.columbiacountyny.com)
