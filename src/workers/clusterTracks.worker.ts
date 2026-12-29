import { clusterTracks, type ClusterableTrack } from '../core/clusterTracks';

self.onmessage = ({ data }: MessageEvent<ClusterableTrack[]>) => {
  self.postMessage(clusterTracks(data));
};
