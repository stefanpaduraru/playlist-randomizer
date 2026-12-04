import getEnvironmentVariable from '../constants/environment';

// Calls go through our own backend (a Cloudflare Pages Function under
// functions/api/youtube), which adds the YouTube API key server-side.
const apiBaseURL = getEnvironmentVariable('REACT_APP_API_URL') || '/api/youtube';

export function getPlaylistDataById(playlistId) {
  const params = new URLSearchParams({ id: playlistId });
  return fetch(`${apiBaseURL}/playlists?${params}`);
}

export function getPlaylistItemData(playlistId, nextPageToken = false) {
  const params = new URLSearchParams({ playlistId });
  if (nextPageToken) {
    params.set('pageToken', nextPageToken);
  }
  return fetch(`${apiBaseURL}/playlistItems?${params}`);
}
