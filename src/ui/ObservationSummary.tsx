import { Text } from '@astryxdesign/core/Text';

export type Observations = {
  measured: number; attempted: number; affected: number; completed: number; unsuccessful: number; excluded: number;
};

export function ObservationSummary({ data }: { data?: Observations }) {
  if (!data) return null;
  return (
    <Text type="supporting">
      {data.excluded > 0 && data.excluded + ' excluded for sleep · '}
      Compactions {data.measured ? data.completed : '—'}
      {data.measured > 0 && ' · ' + data.affected + '/' + data.measured + ' recorded runs compacted'}
      {data.unsuccessful > 0 && ' · ' + data.unsuccessful + ' unsuccessful'}
      {data.attempted > data.measured && ' · ' + (data.attempted - data.measured) + ' unknown'}
    </Text>
  );
}
