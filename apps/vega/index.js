import './src/engine.ts';
import { AppRegistry } from 'react-native';
import { App } from './src/App.tsx';
import { name } from './app.json';

AppRegistry.registerComponent(name, () => App);
